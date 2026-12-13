//! 物理多库的线格式。
//!
//! 只描述“有哪些库、哪个是默认库、新建库要什么参数”。
//! 换库不是 HTTP 动作，而是换请求前缀（`/{library_id}/api/...`）。

use serde::{Deserialize, Serialize};

/// 一个库的对外描述。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryDTO {
    pub id: String,
    pub name: String,
    /// 库根目录的绝对路径。
    pub root: String,
    /// 最近打开时间（RFC3339），列表按它倒序。
    pub last_opened: String,
    /// 是否是默认库：裸 `/api/...` 落到它（扩展截图 / 剪藏的归属库）。
    pub current: bool,
}

/// 库列表 + 默认库 id。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryListResponse {
    pub libraries: Vec<LibraryDTO>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_id: Option<String>,
}

/// 新建库：只落盘 + 登记；第一个库会自动成为默认库。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateLibraryRequest {
    pub name: String,
    /// 库根目录绝对路径。
    pub root: String,
}

/// 新建库的返回：注册表条目。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateLibraryResponse {
    pub library: LibraryDTO,
}
