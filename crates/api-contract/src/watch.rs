//! 监控目录契约（迭代 05）。
//!
//! `path` 一律是 `normalize_for_db` 之后的绝对路径，前端不要自己拼。

use serde::{Deserialize, Serialize};

/// `GET /api/watch-roots` 的元素。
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

/// `POST /api/watch-roots` 的处理结果。
///
/// 监控根集合始终维护为「互不包含的极大根」：添加父目录会自动吸收已有子根，
/// 添加已被覆盖的子目录则幂等返回，不再报 `WATCH_ROOT_OVERLAP`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchRootCreateOutcome {
    /// 新增了一条互不包含的根。
    Added,
    /// 完全相同的根已存在。
    AlreadyAdded,
    /// 已有祖先根覆盖了本次路径，保持原根不变。
    AlreadyCovered,
    /// 本次路径是已有子根的父目录，已自动替换（吸收）这些子根。
    Replaced,
}

/// `POST /api/watch-roots` 的响应体。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateWatchRootResponse {
    /// 生效的监控根：`added`/`replaced` 时是本次新增的根，
    /// `already_added`/`already_covered` 时是已存在的那条根。
    pub root: WatchRootDTO,
    pub outcome: WatchRootCreateOutcome,
    /// `replaced` 时被自动合并掉的原有子根，按创建时间排序。
    #[serde(default)]
    pub replaced_roots: Vec<WatchRootDTO>,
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
