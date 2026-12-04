//! 可嵌入的服务端：同一个 crate 既可以被 Tauri 壳在进程内启动，
//! 也可以编译成独立二进制单独部署。

pub mod assets;
pub mod config;
pub mod db;
pub mod error;
pub mod local_models;
pub mod router;
pub mod utils;

pub use config::{ConfigError, ServerConfig};
pub use router::build_router;

use std::{future::Future, io, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::{broadcast, oneshot},
};
use tokio_util::sync::CancellationToken;

use assets::{
    analysis::AnalysisWorker,
    embed::ClipService,
    events::SseEvent,
    scanner::ScanRegistry,
    watcher::WatchService,
};
use db::Db;
use model_runtime::ModelManager;

/// 所有 handler 共享的状态。
#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub config: Arc<ServerConfig>,
    /// 扫描任务只活在进程内，重启后旧 scan_id 一律 404。
    pub scans: ScanRegistry,
    /// SSE 广播通道，容量 256，落后客户端丢事件不断流。
    pub events: broadcast::Sender<SseEvent>,
    /// 文件夹监控。构造时不挂任何目录，由 `start()` 读 `watch_roots` 挂载。
    pub watch: Arc<WatchService>,
    /// 本地模型管理（D-056）。
    pub models: Arc<ModelManager>,
    /// CLIP 推理会话（D-057）；懒加载。
    pub clip: Arc<ClipService>,
}

impl AppState {
    pub fn new(db: Db, config: ServerConfig, models: Arc<ModelManager>) -> Self {
        let (events, _) = broadcast::channel(256);
        let config = Arc::new(config);
        let watch = Arc::new(WatchService::new(
            db.clone(),
            config.clone(),
            events.clone(),
        ));
        let clip = Arc::new(ClipService::new(Arc::clone(&models)));
        Self {
            db,
            config,
            scans: ScanRegistry::default(),
            events,
            watch,
            models,
            clip,
        }
    }
}

/// 绑定端口并构造服务，但**不**开始轮询。
///
/// 返回实际监听地址（port = 0 时由系统分配）和 serve future，
/// 调用方自行决定在哪里、哪个 runtime 上跑这个 future。
/// 收到 shutdown 信号后会等现有请求处理完再退出，并关闭连接池。
pub async fn start(
    config: ServerConfig,
    shutdown_rx: oneshot::Receiver<()>,
) -> io::Result<(SocketAddr, impl Future<Output = io::Result<()>> + 'static)> {
    // 先校验配置，非法 CORS 直接启动失败，而不是静默放开所有来源。
    config
        .validate()
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;

    // 数据库必须在使用前就绪：建库、跑 migration、失败即启动失败。
    let db = db::Db::connect(&config.db_path)
        .await
        .map_err(|error| io::Error::other(format!("数据库初始化失败: {error:#}")))?;
    let pool = db.pool().clone();

    let thumbnails_dir = config.thumbnails_dir();
    std::fs::create_dir_all(&thumbnails_dir)
        .map_err(|error| io::Error::other(format!("创建缩略图目录失败: {error}")))?;

    let models_dir = config.models_dir();
    std::fs::create_dir_all(&models_dir)
        .map_err(|error| io::Error::other(format!("创建模型目录失败: {error}")))?;
    let models = local_models::open_manager(&models_dir)
        .map_err(|error| io::Error::other(format!("初始化模型管理失败: {error}")))?;

    // 进程被杀时残留的 running 任务先收回去，否则它们永远不会再被调度。
    assets::analysis::recover_stale_jobs(&db)
        .await
        .map_err(|error| io::Error::other(format!("恢复中断任务失败: {error:#}")))?;

    // FTS 存量回填：迭代 02 的旧库里没有索引行，不补的话搜索永远为空。
    // 失败只告警不阻断启动——搜索退化，但素材库仍可用。
    if let Err(error) = assets::search::ensure_fts_backfill(&db).await {
        tracing::warn!(error = %format!("{error:#}"), "FTS 索引回填失败，搜索结果可能不完整");
    }

    // 颜色存量回填：迭代 03 之前的库里 color_dominant 全是 NULL，不补就没法按颜色筛。
    // 单次最多 1000 条，避免旧库首次启动就把队列塞满。
    if let Err(error) = assets::analysis::enqueue_color_backfill(&db, 1000).await {
        tracing::warn!(error = %format!("{error:#}"), "颜色任务回填失败，颜色筛选可能不完整");
    }

    // 语义向量回填：仅在已启用 embedding_clip 时入队（D-057）。
    if let Ok(prefs) = models.preferences() {
        if let Some(model_id) = prefs
            .enabled
            .get(model_runtime::ModelRole::EmbeddingClip.as_str())
        {
            if let Err(error) =
                assets::embed::enqueue_embed_backfill(&db, model_id, 1000).await
            {
                tracing::warn!(
                    error = %format!("{error:#}"),
                    "embed 任务回填失败，语义搜索可能不完整"
                );
            }
        }
    }

    let state = AppState::new(db.clone(), config.clone(), models);

    // 文件夹监控：`watch_roots` 为空时不创建 watcher。挂载失败只告警——
    // 手动扫描、搜索、缩略图都不依赖它，不该因为监控起不来就拒绝服务。
    if let Err(error) = state.watch.start().await {
        tracing::warn!(
            error = %format!("{error:#}"),
            "文件夹监控启动失败，本次运行不会自动同步目录变化"
        );
    }

    let app = build_router(&config, state.clone())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;

    // 分析 worker 全进程只启一个调度循环。
    let shutdown = CancellationToken::new();
    let worker = Arc::new(AnalysisWorker::new(
        db,
        config.resolve_ffmpeg(),
        thumbnails_dir,
        state.events.clone(),
        Arc::clone(&state.clip),
    ));
    let worker_handle = tokio::spawn(worker.run(shutdown.clone()));

    let listener = TcpListener::bind(config.addr()).await?;
    let addr = listener.local_addr()?;
    let watch = state.watch.clone();

    // axum 0.8 的 WithGracefulShutdown 实现的是 IntoFuture，包一层才能作为 Future 返回。
    // 关闭顺序：停监控（它还在写库）→ 停在途任务 10 秒 → 关池让 WAL 做 checkpoint。
    let server = async move {
        let result = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
                shutdown.cancel();
            })
            .await;
        watch.stop().await;
        let _ = tokio::time::timeout(Duration::from_secs(10), worker_handle).await;
        pool.close().await;
        result
    };

    Ok((addr, server))
}
