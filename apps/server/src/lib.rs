//! 可嵌入的服务端：同一个 crate 既可以被 Tauri 壳在进程内启动，
//! 也可以编译成独立二进制单独部署。

pub mod assets;
pub mod auth;
pub mod config;
pub mod db;
pub mod error;
pub mod library;
pub mod library_api;
pub mod library_ctx;
pub mod library_export;
pub mod local_models;
pub mod local_tools;
pub mod mcp;
pub mod router;
pub mod settings_api;
pub mod utils;
pub mod web;

#[cfg(test)]
pub mod test_support;

pub use config::{ConfigError, ServerConfig};
pub use library_ctx::{LibraryContext, LibraryRegistry};
pub use router::build_router;

use std::{future::Future, io, net::SocketAddr, path::Path, sync::Arc, time::Duration};

use axum::{
    extract::FromRequestParts,
    http::request::Parts,
};
use tokio::{
    net::TcpListener,
    sync::{broadcast, oneshot},
};
use tokio_util::sync::CancellationToken;

use assets::{
    analysis::{AnalysisWorker, WorkerLimits},
    collect::CollectService,
    embed::ClipService,
    events::SseEvent,
    notifications::NotificationHub,
    scan_filter::ScanFilter,
    scanner::ScanRegistry,
    text_embed::TextEmbedService,
    watcher::WatchService,
};
use db::Db;
use library::LibraryMeta;
use model_runtime::ModelManager;

/// 进程级共享状态。
///
/// 迭代 42 起这里**不再有「当前库」**：`db` / 缩略图目录 / 监控归
/// [`LibraryContext`]（每个库一份）；进程留跨库的东西——全局库、任务队列、
/// 采集服务、模型、工具、SSE、扫描登记表。handler 通过 [`LibState`] 拿库内资源。
#[derive(Clone)]
pub struct AppState {
    /// 全局库（`{app_dir}/mediaforge.db`）：库注册表、应用设置、分析/下载任务队列。
    pub global: Db,
    /// 进程级配置（端口 / CORS / `app_dir`）。库内目录一律走 [`ServerConfig::for_library`]，
    /// 这里的 `data_dir` 不指向任何库。
    pub config: Arc<ServerConfig>,
    /// 已打开的库。换库 = 换请求前缀，不再重启服务（D-093）。
    pub registry: Arc<LibraryRegistry>,
    /// 扫描任务只活在进程内，重启后旧 scan_id 一律 404。
    pub scans: ScanRegistry,
    /// SSE 广播通道，容量 256，落后客户端丢事件不断流。
    pub events: broadcast::Sender<SseEvent>,
    /// 本地模型管理（D-056）。
    pub models: Arc<ModelManager>,
    /// CLIP 推理会话（D-057）；懒加载。
    pub clip: Arc<ClipService>,
    /// 描述文本向量会话（D-059）；懒加载。
    pub text: Arc<TextEmbedService>,
    /// 外部工具 ffmpeg / yt-dlp 的安装与版本切换（D-060）。
    pub tools: Arc<model_runtime::ToolManager>,
    /// 采集下载：任务在全局库，按 library_id 解析目标库目录。
    pub collect: Arc<CollectService>,
    /// 扫描 / 分析失败等应用内通知。
    pub notifications: Arc<NotificationHub>,
    /// 分析 worker 的并发闸门与功能开关：设置 API 热更新、worker 取任务时读。
    pub analysis_limits: Arc<WorkerLimits>,
}

impl AppState {
    /// 构造进程级状态。库由 [`LibraryRegistry::open`] 随后打开。
    pub fn new(config: ServerConfig, global: Db, models: Arc<ModelManager>) -> Self {
        let (events, _) = broadcast::channel(256);
        let tools = local_tools::open_manager(&config.tools_dir(), config.ffmpeg_path.clone());
        let registry = Arc::new(LibraryRegistry::new(
            global.clone(),
            Arc::new(config.clone()),
            events.clone(),
        ));
        let clip = Arc::new(ClipService::new(Arc::clone(&models)));
        let text = Arc::new(TextEmbedService::new(Arc::clone(&models)));
        let collect = CollectService::new(
            global.clone(),
            Arc::clone(&tools),
            Arc::clone(&registry),
            events.clone(),
        );
        let notifications = Arc::new(NotificationHub::new(events.clone()));
        let analysis_limits = Arc::new(WorkerLimits::default());
        Self {
            global,
            config: Arc::new(config),
            registry,
            scans: ScanRegistry::default(),
            events,
            models,
            clip,
            text,
            tools,
            collect,
            notifications,
            analysis_limits,
        }
    }
}

/// handler 拿到的「本库视图」：字段名与 [`AppState`] 一致，库内项换成本库的。
///
/// 这样 60 多个 handler 的函数体不用改一个字（`state.db` 依旧写），只需把参数
/// 从 `State(state): State<AppState>` 换成 `state: LibState`。
pub struct LibState {
    pub db: Db,
    pub global: Db,
    /// 本库视图的配置：`data_dir` / `db_path` 指向库根，全局项与进程一致。
    pub config: Arc<ServerConfig>,
    pub library: Arc<LibraryMeta>,
    pub scans: ScanRegistry,
    pub events: broadcast::Sender<SseEvent>,
    pub scan_filter: Arc<ScanFilter>,
    pub watch: Arc<WatchService>,
    pub models: Arc<ModelManager>,
    pub clip: Arc<ClipService>,
    pub text: Arc<TextEmbedService>,
    pub tools: Arc<model_runtime::ToolManager>,
    pub notifications: Arc<NotificationHub>,
    /// 分析闸门与开关：库内接口（如手动转写）需要据此判断功能是否被关掉。
    pub analysis_limits: Arc<WorkerLimits>,
}

impl FromRequestParts<AppState> for LibState {
    type Rejection = error::ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // 由 `router::rewire_library` 中间件塞进 extensions；缺失说明路由既没带库前缀也没落默认库。
        let ctx = parts
            .extensions
            .get::<Arc<LibraryContext>>()
            .cloned()
            .ok_or(error::ApiError::LibraryNotFound)?;
        Ok(Self {
            db: ctx.db.clone(),
            global: state.global.clone(),
            config: Arc::clone(&ctx.config),
            library: ctx.meta(),
            scans: state.scans.clone(),
            events: state.events.clone(),
            scan_filter: Arc::clone(&ctx.filter),
            watch: Arc::clone(&ctx.watch),
            models: Arc::clone(&state.models),
            notifications: Arc::clone(&state.notifications),
            clip: Arc::clone(&state.clip),
            text: Arc::clone(&state.text),
            tools: Arc::clone(&state.tools),
            analysis_limits: Arc::clone(&state.analysis_limits),
        })
    }
}

/// 把注册表里的库逐个打开；注册表为空就什么都不做（服务照样起来等 `/init` 建库）。
///
/// 目录不存在的库跳过并告警：外接盘没插时不该让整个服务起不来。
async fn open_registered(state: &AppState) {
    let entries = match library::list(&state.global).await {
        Ok(entries) => entries,
        Err(error) => {
            tracing::warn!(error = %format!("{error:#}"), "读取库注册表失败，本次不打开任何库");
            return;
        }
    };
    for entry in entries {
        if state.registry.get(&entry.id).is_some() {
            continue;
        }
        if !Path::new(&entry.root).exists() {
            tracing::warn!(
                library = %entry.id,
                root = %entry.root,
                "库目录不存在，本次不加载（插回原盘后重启即可）"
            );
            continue;
        }
        if let Err(error) = state.registry.open(&entry.root, None).await {
            tracing::warn!(
                library = %entry.id,
                root = %entry.root,
                error = %format!("{error:#}"),
                "打开库失败，本次不加载"
            );
        }
    }
}

/// 历史数据回填：向量 / 媒体元数据。逐库跑，只在对应能力已启用时入队。
async fn backfill_libraries(state: &AppState) {
    // CLIP（图像向量）不在启动回填：它只在真正用到时（以图搜图 / 扫描分析的 embed 任务）
    // 才由 ClipService 懒加载，空闲超时再释放，避免后台常驻 ~225 MB。
    let text_model = state.text.enabled_model_id().ok().flatten();
    let ffmpeg_ready = state
        .tools
        .executable(model_runtime::ToolId::Ffmpeg)
        .is_some();

    // 转写临时目录：上次进程被杀可能留下半成品 wav / vtt，启动时整体清掉。
    for ctx in state.registry.all() {
        let asr_tmp = ctx.config.asr_tmp_dir();
        if let Err(error) = std::fs::remove_dir_all(&asr_tmp) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path = %asr_tmp.display(), %error, "清理转写临时目录失败");
            }
        }

        // `duration_ms` 为空的历史素材重新入队（缩略图已存在会被复用）。
        // 没有 ffmpeg 时跳过：否则每个素材都会立刻落一条 failed 任务，纯属垃圾。
        if ffmpeg_ready {
            if let Err(error) = assets::analysis::enqueue_metadata_backfill(
                &ctx.db,
                &state.global,
                ctx.id(),
                200,
            )
            .await
            {
                tracing::warn!(
                    library = %ctx.id(),
                    error = %format!("{error:#}"),
                    "媒体元数据回填失败，历史素材的宽高/时长可能仍为空"
                );
            }
        }

        if let Some(model_id) = &text_model {
            if let Err(error) = assets::text_embed::enqueue_text_backfill(
                &ctx.db,
                &state.global,
                ctx.id(),
                model_id,
                1000,
            )
            .await
            {
                tracing::warn!(
                    library = %ctx.id(),
                    error = %format!("{error:#}"),
                    "embed_text 任务回填失败，描述检索可能不完整"
                );
            }
        }
    }
    if !ffmpeg_ready {
        tracing::info!("未找到 ffmpeg，跳过历史素材元数据回填");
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

    // 全局库：库注册表与设置的家，不随库搬走（D-092）。
    let global = db::Db::connect_global(&config.global_db_path())
        .await
        .map_err(|error| io::Error::other(format!("全局数据库初始化失败: {error:#}")))?;
    let global_pool = global.pool().clone();

    let models_dir = config.models_dir();
    std::fs::create_dir_all(&models_dir)
        .map_err(|error| io::Error::other(format!("创建模型目录失败: {error}")))?;

    let models = local_models::open_manager(&models_dir)
        .map_err(|error| io::Error::other(format!("初始化模型管理失败: {error}")))?;

    // 进程级状态（全局库 + 模型 + 工具 + 空的库注册表）。
    let state = AppState::new(config.clone(), global, models);

    // 应用持久化的采集并发上限（默认 8）。AppState::new 是同步的，读 KV 放到这里。
    state.collect.apply_stored_concurrency().await;
    // 同理读回分析闸门与功能开关（默认全开 / 硬编码并发），再启动 worker。
    state.analysis_limits.apply_stored(&state.global).await;
    // 单文件准入上限（默认 4GB）——scanner / watcher 读的是进程级原子变量。
    assets::scanner::apply_stored_max_file_size(&state.global).await;

    // 只打开全局注册表里登记过的库。**一个都没有也照常启动**：注册表为空说明还没建库，
    // 前端会落到 `/init` 引导页；建库走 `POST /api/libraries`，`registry.open` 当场把它打开。
    // 不再有「启动库」——它曾是 `data_dir` 的隐式约定，也是旧版把全局库当库根导致的错位源头。
    open_registered(&state).await;

    // 历史数据回填与转写临时目录清理：逐库。
    backfill_libraries(&state).await;

    // 监控：逐库。挂载失败只告警（手动扫描、搜索、缩略图都不依赖它们）。
    state.registry.start_services().await;

    // 采集：进程级一份；任务在全局库。
    state.collect.start();

    // 进程重启后把全局队列里残留的 running 收回去。
    if let Err(error) = assets::analysis::recover_stale_jobs(&state.global).await {
        tracing::warn!(error = %format!("{error:#}"), "恢复中断分析任务失败");
    }

    let app = build_router(&config, state.clone())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;

    let shutdown = CancellationToken::new();

    // 分析 worker：全进程一个调度循环，按 job.library_id 解析目标库。
    let worker = Arc::new(AnalysisWorker::new(
        state.global.clone(),
        Arc::clone(&state.registry),
        Arc::clone(&state.tools),
        state.events.clone(),
        Arc::clone(&state.notifications),
        Arc::clone(&state.clip),
        Arc::clone(&state.text),
        Arc::clone(&state.analysis_limits),
    ));
    let worker_handle = tokio::spawn(worker.run(shutdown.clone()));

    // CLIP 会话空闲回收：每 30s 检查一次，闲置超过 CLIP_IDLE_TTL 就释放 ONNX 会话。
    // 未加载时 evict_if_idle 是 no-op；随进程 shutdown 退出。
    let clip_for_idle = Arc::clone(&state.clip);
    let idle_shutdown = shutdown.clone();
    let idle_handle = tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(30));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = idle_shutdown.cancelled() => break,
                _ = ticker.tick() => {
                    if clip_for_idle.evict_if_idle(assets::embed::CLIP_IDLE_TTL) {
                        tracing::info!("CLIP 会话空闲超时，已释放");
                    }
                }
            }
        }
    });

    let addr = listener.local_addr()?;
    let registry = Arc::clone(&state.registry);

    // axum 0.8 的 WithGracefulShutdown 实现的是 IntoFuture，包一层才能作为 Future 返回。
    // 关闭顺序：停监控（它还在写库）→ 停在途任务 10 秒 → 关池让 WAL 做 checkpoint。
    let server = async move {
        let result = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
                shutdown.cancel();
            })
            .await;
        let _ = tokio::time::timeout(Duration::from_secs(10), worker_handle).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), idle_handle).await;
        registry.close_all().await;
        global_pool.close().await;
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
