//! 监控目录契约（迭代 05）。
//!
//! `path` 一律是 `normalize_for_db` 之后的绝对路径，前端不要自己拼。

use serde::{Deserialize, Serialize};

/// `GET /api/watch-roots` 的元素，也是 `POST` 的响应体。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatchRootDTO {
    pub id: String,
    pub path: String,
    pub recursive: bool,
    pub created_at: String,
}

/// `POST /api/watch-roots` 请求体。`recursive` 缺省为 `true`。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateWatchRootRequest {
    pub path: String,
    pub recursive: Option<bool>,
}

/// `PATCH /api/watch-roots/{id}/rename` 请求体。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RenameWatchFolderRequest {
    /// 新的目录名（仅最后一段，不含路径分隔符）。
    pub new_name: String,
    /// 监控根下的相对子目录；缺省/空串表示重命名监控根本身。
    pub rel: Option<String>,
}

/// `PATCH /api/watch-roots/{id}/rename` 响应体。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenameWatchFolderResponse {
    pub name: String,
    /// 重命名后的规范化绝对路径（监控根本身或其子目录）。
    pub path: String,
}

/// `GET /api/watch-roots/{id}/subfolders` 的下一级子目录。
///
/// `path_prefix` 已是规范化绝对路径（可直接喂给 search 的 `path_prefix`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatchSubfolderDTO {
    pub name: String,
    pub path_prefix: String,
    /// 该前缀下（含子目录）未删除素材数。
    pub asset_count: i64,
}

/// `watch://changed` 的变更类型。
///
/// 由服务端在处理完事件后判定：磁盘上还在就是 created/updated，不在了就是 removed。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchChangeKind {
    Created,
    Updated,
    Removed,
}

/// SSE 事件名。服务端 [`SseEvent::name`] 与前端监听都用这个常量，避免两边各写一份。
pub const WATCH_CHANGED_EVENT: &str = "watch://changed";
