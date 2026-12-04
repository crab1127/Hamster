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
pub const ASSET_THUMBNAIL_PATH: &str = "/api/assets/{id}/thumbnail";
pub const ASSET_TAGS_PATH: &str = "/api/assets/{id}/tags";
pub const ASSET_TAG_BY_ID_PATH: &str = "/api/assets/{id}/tags/{tag_id}";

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

// ============ 监控目录（迭代 05） ============
pub const WATCH_ROOTS_PATH: &str = "/api/watch-roots";
pub const WATCH_ROOT_BY_ID_PATH: &str = "/api/watch-roots/{id}";
