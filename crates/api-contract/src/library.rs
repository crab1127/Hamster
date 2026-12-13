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

/// 修改库信息。目前只有名称——库目录与 id 是身份，不允许通过接口改。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateLibraryRequest {
    pub name: String,
}

// ============ 备份 / 元数据导出 ============

/// 导出范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LibraryExportKind {
    /// 只写一个 `{库名}-metadata-{时间}.json`：标签、虚拟夹、画板、监控根与计数。
    Metadata,
    /// 默认：一个备份目录，含数据库快照 + `library.json` + `metadata.json`，**不含**素材文件。
    #[default]
    Database,
    /// 备份目录 + 库内文件（`assets` / `thumbnails` / `subtitles`）。
    All,
}

/// 库备份 / 元数据导出请求。`target_dir` 由调用方（桌面对话框）选出。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportLibraryRequest {
    pub target_dir: String,
    #[serde(default)]
    pub kind: LibraryExportKind,
}

/// 导出结果：`path` 是备份目录（`database` / `all`）或单个 json 文件（`metadata`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportLibraryResponse {
    pub path: String,
    pub files_written: u64,
    pub bytes_written: u64,
}

/// 一个库的元数据清单：可读、体积有界，**不含**向量、画布正文与素材文件字节。
///
/// 备份目录里的 `metadata.json` 就是它的序列化结果，也用于「导出元数据」单独成文件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryMetadata {
    pub id: String,
    pub name: String,
    pub format_version: u32,
    pub created_at: String,
    /// 库根绝对路径（导出时那一刻的位置）。
    pub root: String,
    pub exported_at: String,
    pub counts: LibraryCounts,
    pub tags: Vec<LibraryTagSummary>,
    pub folders: Vec<LibraryFolderSummary>,
    pub boards: Vec<LibraryBoardSummary>,
    pub watch_roots: Vec<LibraryWatchRootSummary>,
}

/// 计数摘要。`assets` 只数未进回收站的记录。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LibraryCounts {
    pub assets: u64,
    pub trashed: u64,
    pub files: u64,
    pub links: u64,
    pub texts: u64,
    /// `storage_mode = managed` 的素材数（这些文件在库内，搬库随目录走）。
    pub managed: u64,
    pub tags: u64,
    pub folders: u64,
    pub boards: u64,
    pub subtitles: u64,
    pub watch_roots: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryTagSummary {
    pub name: String,
    pub color: String,
    /// 打了这个标签且未删除的素材数。
    pub assets: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryFolderSummary {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub name: String,
    /// 夹内未删除素材数。
    pub assets: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryBoardSummary {
    pub id: String,
    pub name: String,
    /// 画布节点数（不导出节点内容本身）。
    pub nodes: u64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryWatchRootSummary {
    pub path: String,
    pub recursive: bool,
}
