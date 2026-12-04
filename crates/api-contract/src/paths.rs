//! 接口路径常量。
//!
//! 服务端注册路由与前端拼 URL 都从这里取值，避免两边各写一份字符串。
//! 路径参数使用 axum 0.8 的 `{name}` 语法；拼具体 URL 时由调用方替换。

pub const API_PREFIX: &str = "/api";
pub const HEALTH_PATH: &str = "/api/health";
pub const EVENTS_PATH: &str = "/api/events";

// ============ 扫描 ============
pub const SCAN_PATH: &str = "/api/assets/scan";
pub const SCAN_STATUS_PATH: &str = "/api/assets/scan/{scan_id}/status";
pub const SCAN_CANCEL_PATH: &str = "/api/assets/scan/{scan_id}/cancel";

// ============ 素材 ============
pub const ASSETS_PATH: &str = "/api/assets";
pub const ASSETS_BATCH_PATH: &str = "/api/assets/batch";
pub const ASSETS_DUPLICATES_PATH: &str = "/api/assets/duplicates";
pub const ASSET_BY_ID_PATH: &str = "/api/assets/{id}";
pub const ASSET_RESTORE_PATH: &str = "/api/assets/{id}/restore";
pub const ASSET_THUMBNAIL_PATH: &str = "/api/assets/{id}/thumbnail";
pub const ASSET_TAGS_PATH: &str = "/api/assets/{id}/tags";
pub const ASSET_TAG_BY_ID_PATH: &str = "/api/assets/{id}/tags/{tag_id}";

// ============ 回收站（迭代 11） ============
pub const TRASH_PATH: &str = "/api/trash";
pub const TRASH_EMPTY_PATH: &str = "/api/trash/empty";
pub const TRASH_ITEM_PATH: &str = "/api/trash/{id}";

// ============ 虚拟文件夹（迭代 12） ============
pub const VIRTUAL_FOLDERS_PATH: &str = "/api/virtual-folders";
pub const VIRTUAL_FOLDERS_TREE_PATH: &str = "/api/virtual-folders/tree";
pub const VIRTUAL_FOLDER_BY_ID_PATH: &str = "/api/virtual-folders/{id}";
pub const VIRTUAL_FOLDER_MEMBERS_PATH: &str = "/api/virtual-folders/{id}/members";

// ============ 标签 ============
pub const TAGS_PATH: &str = "/api/tags";
pub const TAG_BY_ID_PATH: &str = "/api/tags/{id}";

// ============ 智能集合 ============
pub const COLLECTIONS_PATH: &str = "/api/collections";
pub const COLLECTION_BY_ID_PATH: &str = "/api/collections/{id}";
pub const COLLECTION_ASSETS_PATH: &str = "/api/collections/{id}/assets";

// ============ 搜索 ============
pub const SEARCH_PATH: &str = "/api/search";
pub const SEARCH_IDS_PATH: &str = "/api/search/ids";

// ============ 监控目录（迭代 05） / 文件夹子树（迭代 10） ============
pub const WATCH_ROOTS_PATH: &str = "/api/watch-roots";
pub const WATCH_ROOT_BY_ID_PATH: &str = "/api/watch-roots/{id}";
pub const WATCH_ROOT_SUBFOLDERS_PATH: &str = "/api/watch-roots/{id}/subfolders";

// ============ 本地模型（迭代 13） ============
pub const MODELS_PATH: &str = "/api/models";
pub const MODELS_PREFERENCES_PATH: &str = "/api/models/preferences";
pub const MODEL_BY_ID_PATH: &str = "/api/models/{id}";
pub const MODEL_INSTALL_PATH: &str = "/api/models/{id}/install";
pub const MODEL_CANCEL_PATH: &str = "/api/models/{id}/cancel";
pub const MODEL_STATUS_PATH: &str = "/api/models/{id}/status";
