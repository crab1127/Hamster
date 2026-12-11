//! 可嵌入的服务端：同一个 crate 既可以被 Tauri 壳在进程内启动，
//! 也可以编译成独立二进制单独部署。

pub mod assets;
pub mod config;
pub mod db;
pub mod error;
pub mod local_models;
pub mod local_tools;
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
    scan_filter::ScanFilter,
    scanner::ScanRegistry,
    text_embed::TextEmbedService,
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
    /// 导入过滤规则（迭代 34）：目录扫描与文件夹监控共用同一份配置。
    pub scan_filter: Arc<ScanFilter>,
    /// 文件夹监控。构造时不挂任何目录，由 `start()` 读 `watch_roots` 挂载。
    pub watch: Arc<WatchService>,
    /// 本地模型管理（D-056）。
    pub models: Arc<ModelManager>,
    /// CLIP 推理会话（D-057）；懒加载。
    pub clip: Arc<ClipService>,
    /// 描述文本向量会话（D-059）；懒加载。
    pub text: Arc<TextEmbedService>,
    /// 外部工具 ffmpeg / yt-dlp 的安装与版本切换（D-060）。
    pub tools: Arc<model_runtime::ToolManager>,
    /// 素材采集：yt-dlp 搜索与下载任务（D-061）。
    pub collect: Arc<crate::assets::collect::CollectService>,
}

impl AppState {
    pub fn new(db: Db, config: ServerConfig, models: Arc<ModelManager>) -> Self {
        let (events, _) = broadcast::channel(256);
        let config = Arc::new(config);
        let scan_filter = Arc::new(ScanFilter::new(&config.data_dir));
        // 准入门槛只有这套规则（default-allow），首次启动必须把默认规则落盘，
        // 否则「空规则」等于全放行，扫一次系统盘就会灌进几万个程序文件。
        if let Err(error) = scan_filter.ensure_defaults() {
            tracing::warn!(%error, "播种默认导入过滤规则失败，本次按空规则（全放行）启动");
        }
        let watch = Arc::new(WatchService::new(
            db.clone(),
            config.clone(),
            events.clone(),
            Arc::clone(&scan_filter),
        ));
        let clip = Arc::new(ClipService::new(Arc::clone(&models)));
        let text = Arc::new(TextEmbedService::new(Arc::clone(&models)));
        let tools = local_tools::open_manager(&config.tools_dir(), config.ffmpeg_path.clone());
        let collect = crate::assets::collect::CollectService::new(
            db.clone(),
            Arc::clone(&tools),
            config.downloads_dir(),
            config.subtitles_dir(),
        );
        Self {
            db,
            config,
            scans: ScanRegistry::default(),
            events,
            scan_filter,
            watch,
            models,
            clip,
            text,
            tools,
            collect,
        }
    }
}

/// 按 [`ServerConfig::port_candidates`] 依次绑定，返回已绑定的 listener。
///
/// 桌面版从 18321 起试（迭代 20 / D-066）：端口可预测，浏览器扩展才能找到服务端。
/// 只有「端口被占用」才继续试下一个；其它错误（权限、地址不可用）直接失败，
/// 否则会把配置错误伪装成端口冲突。
async fn bind_listener(config: &ServerConfig) -> io::Result<TcpListener> {
    let candidates = config.port_candidates();
    let mut last_error = None;

    for (index, port) in candidates.iter().enumerate() {
        match TcpListener::bind(SocketAddr::new(config.host, *port)).await {
            Ok(listener) => {
                if index > 0 {
                    tracing::warn!(
                        port,
                        preferred = candidates[0],
                        "首选端口被占用，已改用相邻端口（扩展会在同一区间内探测到它）"
                    );
                }
                return Ok(listener);
            }
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
                last_error = Some(error);
            }
            Err(error) => return Err(error),
        }
    }

    Err(last_error.unwrap_or_else(|| {
        io::Error::new(
            io::ErrorKind::AddrInUse,
            format!(
                "{}–{} 全部被占用，无法启动服务端",
                candidates.first().copied().unwrap_or(0),
                candidates.last().copied().unwrap_or(0)
            ),
        )
    }))
}

/// 绑定端口并构造服务，但**不**开始轮询。
///
/// 返回实际监听地址（`port = 0` 时由系统分配）和 serve future，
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

    // 尽早占住端口：后面的建库 / 回填可能要好几十秒，等到最后再绑的话，
    // 端口冲突会在用户等完一长串初始化之后才暴露。
    let listener = bind_listener(&config).await?;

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

    // 采集下载目录：下载前先保证存在（yt-dlp 不会自己建多级目录）。
    let downloads_dir = config.downloads_dir();
    std::fs::create_dir_all(&downloads_dir)
        .map_err(|error| io::Error::other(format!("创建下载目录失败: {error}")))?;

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

    // 剪藏配图补标内联附件（迭代 26）：旧库里它们还是独立素材，会挤在列表里。
    // 幂等，且只影响旧数据，失败不阻断启动。
    if let Err(error) = assets::web::backfill_attachment_marks(&db).await {
        tracing::warn!(
            error = %format!("{error:#}"),
            "剪藏附件标记回填失败，旧剪藏图片可能仍显示在列表里"
        );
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

    // 采集服务：收回残留任务（→ paused）并起进度落库循环。
    state.collect.start();

    // 音频/视频元数据回填（迭代 19 / D-062）：`duration_ms` 为空的历史素材重新入队
    // thumbnail（缩略图已存在会被复用，实际只多一次 ffmpeg 探测）。
    // 没有 ffmpeg 时跳过：否则每个素材都会立刻落一条 failed 任务，纯属垃圾。
    if state
        .tools
        .executable(model_runtime::ToolId::Ffmpeg)
        .is_some()
    {
        if let Err(error) = assets::analysis::enqueue_metadata_backfill(&db, 200).await {
            tracing::warn!(
                error = %format!("{error:#}"),
                "媒体元数据回填失败，历史素材的宽高/时长可能仍为空"
            );
        }
    } else {
        tracing::info!("未找到 ffmpeg，跳过历史素材元数据回填");
    }

    // 描述文本向量回填：仅在已启用 embedding_text 时入队（D-059）。
    if let Some(model_id) = state
        .text
        .enabled_model_id()
        .ok()
        .flatten()
    {
        if let Err(error) = assets::text_embed::enqueue_text_backfill(&db, &model_id, 1000).await {
            tracing::warn!(
                error = %format!("{error:#}"),
                "embed_text 任务回填失败，描述检索可能不完整"
            );
        }
    }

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
    // 转写临时目录：上次进程被杀可能留下半成品 wav / vtt，启动时整体清掉。
    let asr_tmp = config.asr_tmp_dir();
    if let Err(error) = std::fs::remove_dir_all(&asr_tmp) {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(path = %asr_tmp.display(), %error, "清理转写临时目录失败");
        }
    }

    let worker = Arc::new(AnalysisWorker::new(
        db,
        Arc::clone(&state.tools),
        thumbnails_dir,
        state.events.clone(),
        Arc::clone(&state.clip),
        Arc::clone(&state.text),
        asr_tmp,
        config.subtitles_dir(),
    ));
    let worker_handle = tokio::spawn(worker.run(shutdown.clone()));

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

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[tokio::test]
    async fn bind_listener_skips_occupied_port() {
        // 先占住一个系统分配的端口，再把它作为区间起点：
        // 端口可预测的前提是「被占用就往后挪」，不是直接失败。
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let start = occupied.local_addr().unwrap().port();
        if start > u16::MAX - 4 {
            return; // 撞上端口上限的极端情况不测
        }

        let config = ServerConfig {
            port: start,
            port_attempts: 4,
            ..ServerConfig::default()
        };
        let listener = bind_listener(&config).await.unwrap();
        let port = listener.local_addr().unwrap().port();

        assert!(
            port > start && port < start + 4,
            "应跳过被占用的 {start}，实际绑定 {port}"
        );
    }

    #[tokio::test]
    async fn bind_listener_reports_addr_in_use_when_range_is_single() {
        // 独立部署（port_attempts = 1）不允许漂移：占用即启动失败，错误要能认出来。
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = occupied.local_addr().unwrap().port();

        let config = ServerConfig {
            port,
            port_attempts: 1,
            ..ServerConfig::default()
        };
        let error = bind_listener(&config)
            .await
            .expect_err("唯一端口被占用时应报错");

        assert_eq!(error.kind(), io::ErrorKind::AddrInUse);
    }
}
