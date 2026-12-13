//! 常驻多库的运行时上下文与注册表（迭代 42 / D-093）。
//!
//! 与迭代 41 的分工：
//! - [`crate::library`] 只回答“库是什么、有哪些库”（`library.json` + `libraries` 表）；
//! - 这里回答“库跑起来长什么样”：一个 [`LibraryContext`] 持有一个库的**连接池、
//!   派生配置、导入规则、监控服务**，进程内可同时存在多份；
//! - 「当前库」不再是进程状态，而是**请求参数**：`/{library_id}/api/...`。
//!
//! 没带库 id 的裸 `/api/...`（浏览器扩展）落到**默认库**：
//! `app_settings.collect.default_library_id`；未配置则裸路径 404。

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};

use tokio::sync::{broadcast, Mutex};

use crate::{
    assets::{
        events::SseEvent,
        scan_filter::ScanFilter,
        watcher::WatchService,
    },
    config::ServerConfig,
    db::Db,
    library::{self, LibraryMeta},
    utils,
};

/// 默认采集库的设置键。
///
/// 语义是「裸 /api 请求落到哪个库」，也就是扩展截图 / 剪藏的归属库：
/// 用户往往希望截图固定进个人库，而不是进刚在界面上点开的那一个。
pub const DEFAULT_LIBRARY_KEY: &str = "collect.default_library_id";

/// [`LibraryRegistry::resolve`] 失败原因：区分「没登记」与「库文件打不开」。
#[derive(Debug)]
pub enum LibraryResolveError {
    NotFound,
    Unavailable(anyhow::Error),
}

impl LibraryResolveError {
    pub fn into_api_error(self) -> crate::error::ApiError {
        match self {
            Self::NotFound => crate::error::ApiError::LibraryNotFound,
            Self::Unavailable(error) => {
                crate::error::ApiError::LibraryUnavailable(format!("{error:#}"))
            }
        }
    }
}

/// 一个**已打开**的库：库内连接与监控绑死在这个库上。
///
/// 采集 / 分析任务队列在全局库，由 [`crate::AppState`] 持有。
pub struct LibraryContext {
    /// 库身份：生命周期内不变（改名不改它）。
    id: String,
    /// 元数据快照：改名时整体替换，读方拿到的永远是完整一致的一份。
    meta: RwLock<Arc<LibraryMeta>>,
    pub db: Db,
    /// 本库视图的配置：`data_dir` / `db_path` 指向库根，其余全局项与进程一致。
    pub config: Arc<ServerConfig>,
    /// 导入过滤规则：每个库一份 `scan-filter.txt`。
    pub filter: Arc<ScanFilter>,
    pub watch: Arc<WatchService>,
}

impl LibraryContext {
    pub fn id(&self) -> &str {
        &self.id
    }

    /// 当前元数据快照（含最新库名）。
    pub fn meta(&self) -> Arc<LibraryMeta> {
        Arc::clone(&self.meta.read().expect("库元数据锁被 poison"))
    }

    /// 改库名：写 `library.json` 后替换内存快照。
    ///
    /// 不改 id / 目录 / 连接池——改名是纯展示层动作。注册表那一行由调用方同步
    /// （[`crate::library::rename_entry`]）。
    pub fn rename(&self, name: &str) -> std::io::Result<()> {
        // 先落盘、拿回新快照，再进临界区——避免持写锁做文件 I/O，
        // 元数据每个请求都会读一次，锁窗口越短越好。
        let updated = library::set_name(self.root(), name)?;
        let mut guard = self.meta.write().expect("库元数据锁被 poison");
        *guard = Arc::new(updated);
        Ok(())
    }

    pub fn root(&self) -> &Path {
        &self.config.data_dir
    }
}

/// 已打开的库集合。用 `std::sync::RwLock`：临界区里没有 `await`，读多写少。
pub struct LibraryRegistry {
    global: Db,
    /// 进程级配置（端口 / CORS / app_dir）。库内目录一律由 [`ServerConfig::for_library`] 派生。
    app: Arc<ServerConfig>,
    events: broadcast::Sender<SseEvent>,
    libs: RwLock<HashMap<String, Arc<LibraryContext>>>,
    /// 打开动作串行化：并发首访同一个库时不能两次跑 migration。
    open_lock: Mutex<()>,
    /// 新库打开后的可选回调（例如补建目录副作用）；分析 worker 已是进程级一份。
    on_open: RwLock<Option<OpenHook>>,
    /// 默认库 id 的缓存。裸 `/api/...` 每个请求都要用，不能每次都查全局库。
    default: RwLock<DefaultCache>,
}

/// 默认库的缓存状态：`Unknown` 表示还没读过全局库。
///
/// 必须区分「没读过」和「读过了但没配置」，否则未配置时每个请求都会多一次 SELECT。
enum DefaultCache {
    Unknown,
    Configured(Option<String>),
}

type OpenHook = Arc<dyn Fn(Arc<LibraryContext>) + Send + Sync>;

impl LibraryRegistry {
    pub fn new(
        global: Db,
        app: Arc<ServerConfig>,
        events: broadcast::Sender<SseEvent>,
    ) -> Self {
        Self {
            global,
            app,
            events,
            libs: RwLock::new(HashMap::new()),
            open_lock: Mutex::new(()),
            on_open: RwLock::new(None),
            default: RwLock::new(DefaultCache::Unknown),
        }
    }

    /// 注册「库打开后做什么」。只允许一个钩子：进程内分析 worker 只能有一套。
    pub fn set_on_open(&self, hook: OpenHook) {
        *self.on_open.write().expect("open hook 锁被 poison") = Some(hook);
    }

    pub fn global(&self) -> &Db {
        &self.global
    }

    pub fn app_config(&self) -> &Arc<ServerConfig> {
        &self.app
    }

    /// 打开（或复用）一个库。**不登记注册表、不刷 last_opened**——那是调用方的事。
    pub async fn open(
        &self,
        root: impl AsRef<Path>,
        fallback_name: Option<&str>,
    ) -> anyhow::Result<Arc<LibraryContext>> {
        let _guard = self.open_lock.lock().await;
        let config = Arc::new(self.app.for_library(root.as_ref()));

        // 先记下“上次打开时的库根”，随后 ensure_meta 会把它刷成当前位置。
        let previous_root = library::read_meta(&config.data_dir)
            .ok()
            .flatten()
            .map(|meta| meta.root)
            .unwrap_or_default();
        let meta = library::ensure_meta(&config.data_dir, fallback_name)?;
        if let Some(existing) = self.get(&meta.id) {
            return Ok(existing);
        }

        for dir in [
            config.thumbnails_dir(),
            config.assets_dir(),
            config.imports_dir(),
            config.downloads_dir(),
            config.subtitles_dir(),
        ] {
            std::fs::create_dir_all(&dir)?;
        }

        let db = Db::connect(&config.db_path).await?;

        // 库被搬过（旧根非空且与当前不同）：把三张表的绝对路径前缀重定位到新根。
        // 原地索引的素材在库外，前缀不匹配，天然不动——这正是“真实文件夹忽略”的约定。
        let current_root = meta.root.clone();
        if !previous_root.is_empty() && previous_root != current_root {
            match crate::assets::db::rebase_library_paths(&db, &previous_root, &current_root).await {
                Ok(affected) => tracing::info!(
                    from = %previous_root,
                    to = %current_root,
                    affected,
                    "检测到库被搬移，已重定位库内文件路径"
                ),
                Err(error) => tracing::error!(
                    %error,
                    "重定位库内路径失败，托管素材可能打不开（可重新扫描修复）"
                ),
            }
        }

        let filter = Arc::new(ScanFilter::new(&config.data_dir));
        // 准入门槛只有这套规则（default-allow），首次打开必须把默认规则落盘，
        // 否则「空规则」等于全放行。
        if let Err(error) = filter.ensure_defaults() {
            tracing::warn!(%error, "播种默认导入过滤规则失败，本次按空规则（全放行）运行");
        }

        let watch = Arc::new(WatchService::new(
            db.clone(),
            self.global.clone(),
            meta.id.clone(),
            Arc::clone(&config),
            self.events.clone(),
            Arc::clone(&filter),
        ));

        let ctx = Arc::new(LibraryContext {
            id: meta.id.clone(),
            meta: RwLock::new(Arc::new(meta)),
            db,
            config,
            filter,
            watch,
        });

        self.libs
            .write()
            .expect("库注册表锁被 poison")
            .insert(ctx.id().to_string(), Arc::clone(&ctx));

        // 钩子在锁外调用：它要做 tokio::spawn，别在持锁时干重活。
        let hook = self.on_open.read().expect("open hook 锁被 poison").clone();
        if let Some(hook) = hook {
            hook(Arc::clone(&ctx));
        }
        Ok(ctx)
    }

    /// 按 id 取已打开的库，不做懒打开。
    pub fn get(&self, id: &str) -> Option<Arc<LibraryContext>> {
        self.libs
            .read()
            .expect("库注册表锁被 poison")
            .get(id)
            .cloned()
    }

    /// 按 id 取库；没打开时查全局注册表并打开它。
    ///
    /// 懒打开让启动不用为每个库跑一遍 migration，代价只是首次访问多几毫秒。
    ///
    /// - 注册表没有这个 id → [`LibraryResolveError::NotFound`]
    /// - 登记了但 `mediaforge.db` 打不开（checksum / 损坏）→ [`LibraryResolveError::Unavailable`]
    pub async fn resolve(&self, id: &str) -> Result<Arc<LibraryContext>, LibraryResolveError> {
        if let Some(ctx) = self.get(id) {
            return Ok(ctx);
        }
        let root: Option<String> = sqlx::query_scalar("SELECT root FROM libraries WHERE id = ?")
            .bind(id)
            .fetch_optional(self.global.pool())
            .await
            .map_err(|error| LibraryResolveError::Unavailable(error.into()))?;
        let Some(root) = root else {
            return Err(LibraryResolveError::NotFound);
        };
        match self.open(PathBuf::from(&root), None).await {
            Ok(ctx) => {
                if ctx.id() != id {
                    // 目录里的 library.json 是另一个库（被替换/重置过）：按 id 认人，不顶替。
                    tracing::warn!(
                        requested = id,
                        actual = ctx.id(),
                        "库登记表的 id 与目录内 library.json 不一致，按目录身份登记"
                    );
                }
                Ok(ctx)
            }
            Err(error) => {
                tracing::warn!(id, %error, "打开库失败");
                Err(LibraryResolveError::Unavailable(error))
            }
        }
    }

    pub fn all(&self) -> Vec<Arc<LibraryContext>> {
        self.libs
            .read()
            .expect("库注册表锁被 poison")
            .values()
            .cloned()
            .collect()
    }

    /// 裸 `/api/...` 落到的库：`app_settings` 里配置的默认库。
    ///
    /// **没有隐式兜底**：没配置就返回 `None`（裸路径 404）。隐式兜底曾经是
    /// 「启动时打开的那个库」，而零库启动之后这个概念已经不存在了；自动设默认只发生在
    /// 建库那一刻（第一个库即默认库）。
    pub async fn default_library(&self) -> Option<Arc<LibraryContext>> {
        let id = self.default_library_id().await?;
        match self.resolve(&id).await {
            Ok(ctx) => Some(ctx),
            Err(error) => {
                tracing::warn!(id, ?error, "默认库已失效（被移除或目录不可用），裸 /api 请求会 404");
                None
            }
        }
    }

    pub async fn default_library_id(&self) -> Option<String> {
        {
            let cache = self.default.read().expect("默认库缓存锁被 poison");
            if let DefaultCache::Configured(id) = &*cache {
                return id.clone();
            }
        }
        let value: Option<String> =
            sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?")
                .bind(DEFAULT_LIBRARY_KEY)
                .fetch_optional(self.global.pool())
                .await
                .ok()
                .flatten();
        let id = value
            .map(|raw| raw.trim().to_string())
            .filter(|value| !value.is_empty());
        *self.default.write().expect("默认库缓存锁被 poison") =
            DefaultCache::Configured(id.clone());
        id
    }

    pub async fn set_default_library(&self, id: &str) -> anyhow::Result<()> {
        let stored = id.to_string();
        let cached = id.to_string();
        let now = utils::now_rfc3339();
        self.global
            .write(move |pool| async move {
                sqlx::query(
                    "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                                    updated_at = excluded.updated_at",
                )
                .bind(DEFAULT_LIBRARY_KEY)
                .bind(&stored)
                .bind(&now)
                .execute(&pool)
                .await?;
                Ok(())
            })
            .await?;
        *self.default.write().expect("默认库缓存锁被 poison") =
            DefaultCache::Configured(Some(cached));
        Ok(())
    }

    /// 启动所有已打开库的后台服务（监控）。
    ///
    /// 挂载失败只告警：手动扫描、搜索、缩略图都不依赖它们。
    /// 采集服务在 [`crate::AppState`] 上启动一次。
    pub async fn start_services(&self) {
        for ctx in self.all() {
            if let Err(error) = ctx.watch.start().await {
                tracing::warn!(
                    library = %ctx.id(),
                    error = %format!("{error:#}"),
                    "文件夹监控启动失败，该库本次运行不会自动同步目录变化"
                );
            }
        }
    }

    /// 关停：先停监控（它还在写库），再关连接池让 WAL 做 checkpoint。
    pub async fn close_all(&self) {
        for ctx in self.all() {
            ctx.watch.stop().await;
            ctx.db.pool().close().await;
        }
    }

    /// 把一个库从常驻集合里移除（只关连接，不动磁盘）。
    pub async fn close(&self, id: &str) {
        let ctx = self
            .libs
            .write()
            .expect("库注册表锁被 poison")
            .remove(id);
        if let Some(ctx) = ctx {
            ctx.watch.stop().await;
            ctx.db.pool().close().await;
        }
    }
}
