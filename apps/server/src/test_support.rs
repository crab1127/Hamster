//! 测试用双库夹具：库库（素材）+ 全局库（分析/下载任务）。
//!
//! 迁移后 `analysis_jobs` / `download_tasks` 在全局库且带 `library_id`，
//! 原先「一个 Db 兼两边」的测试都会编译不过。这里提供最小打开方式。

use std::{path::PathBuf, sync::Arc};

use tokio::sync::broadcast;

use crate::{
    assets::events::SseEvent,
    config::ServerConfig,
    db::Db,
    library,
    library_ctx::LibraryRegistry,
};

/// 临时目录下的一对库：`library` 跑 library migration，`global` 跑 global migration。
pub struct DualDb {
    pub dir: tempfile::TempDir,
    pub library: Db,
    pub global: Db,
    pub library_id: String,
    pub library_root: PathBuf,
    /// 指向库根的配置视图（`data_dir` / `db_path` 都是库内路径）。
    pub config: Arc<ServerConfig>,
    /// 进程级配置（`app_dir` 指向全局资源目录）。
    pub app_config: Arc<ServerConfig>,
}

/// 打开一对临时库；若目录尚未初始化则建 `library.json` 并登记到全局库。
pub async fn dual_db() -> DualDb {
    let dir = tempfile::tempdir().unwrap();
    let app_dir = dir.path().join("app");
    let library_root = dir.path().join("lib");
    std::fs::create_dir_all(&app_dir).unwrap();
    std::fs::create_dir_all(&library_root).unwrap();

    let global = Db::connect_global(&app_dir.join("mediaforge.db"))
        .await
        .unwrap();
    let meta = library::ensure_meta(&library_root, Some("test")).unwrap();
    let root_str = crate::utils::path::normalize_for_db(&library_root);
    library::register(&global, &meta, &root_str).await.unwrap();
    let library = Db::connect(&library_root.join("mediaforge.db"))
        .await
        .unwrap();

    let app_config = Arc::new(ServerConfig {
        app_dir: Some(app_dir.clone()),
        data_dir: app_dir.clone(),
        db_path: app_dir.join("mediaforge.db"),
        ..ServerConfig::default()
    });
    let config = Arc::new(app_config.for_library(&library_root));

    DualDb {
        dir,
        library,
        global,
        library_id: meta.id,
        library_root,
        config,
        app_config,
    }
}

/// 双库 + 已打开该库的 [`LibraryRegistry`]（给 AnalysisWorker / CollectService 用）。
pub async fn dual_db_with_registry() -> (DualDb, Arc<LibraryRegistry>, broadcast::Sender<SseEvent>) {
    let fx = dual_db().await;
    let (events, _) = broadcast::channel(256);
    let registry = Arc::new(LibraryRegistry::new(
        fx.global.clone(),
        Arc::clone(&fx.app_config),
        events.clone(),
    ));
    registry
        .open(&fx.library_root, Some("test"))
        .await
        .unwrap();
    (fx, registry, events)
}
