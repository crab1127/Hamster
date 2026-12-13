//! 数据库行结构（与 migration 一一对应）。
//!
//! 这些类型只在服务端内部使用；跨端传输统一用 `hdm_api_contract` 的 DTO。

use sqlx::FromRow;

#[derive(Debug, Clone, FromRow)]
pub struct AssetRow {
    pub id: String,
    /// file / link / text（迭代 23）。
    pub asset_kind: String,
    pub file_path: String,
    pub file_name: String,
    pub extension: Option<String>,
    pub mime_type: Option<String>,
    pub file_size: Option<i64>,
    pub fast_hash: Option<String>,
    pub full_hash: Option<String>,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub duration_ms: Option<i64>,
    pub fps: Option<f64>,
    pub sample_rate: Option<i32>,
    pub channels: Option<i32>,
    pub color_dominant: Option<String>,
    pub color_palette: Option<String>,
    pub platform_source: Option<String>,
    /// 采集下载的原始链接（迭代 19）。
    pub source_url: Option<String>,
    /// 1–5 星；NULL = 未评分。
    pub rating: Option<i32>,
    pub description: Option<String>,
    /// 截图来源（迭代 25）：`page` / `region`，普通素材为 NULL。
    /// 截图仍然是 `asset_kind = 'file'`，这一列只做来源标记（D-076）。
    pub capture_kind: Option<String>,
    /// 是否有剪藏正文。由 `ASSET_COLUMNS` 里的 `content <> ''` 现算，
    /// 不进库（正文本身动辄上万字，列表不能整列读出来）。
    pub has_content: i64,
    /// 存储语义：`reference`（原地索引）/ `managed`（库内托管，搬库随行）。
    pub storage_mode: String,
    /// 托管素材相对库根的路径；reference 为 NULL。
    pub rel_path: Option<String>,
    /// 托管前的原始位置（溯源用），不参与路径解析。
    pub source_path: Option<String>,
    pub usage_status: i32,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
pub struct TagRow {
    pub id: String,
    pub name: String,
    pub color: String,
    pub created_at: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct CollectionRow {
    pub id: String,
    pub name: String,
    pub filter_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct JobRow {
    pub id: String,
    pub library_id: String,
    pub asset_id: String,
    pub job_type: String,
    pub state: String,
    pub priority: i32,
    pub attempts: i32,
    pub max_attempts: i32,
    pub error_message: Option<String>,
    pub result_json: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

/// 缩略图读取结果（迭代 46：缩略图内联进 assets，单张）。
///
/// `size_type` / `format` 保留为常量值，让旧调用方（`?size=` 兼容）无需改动结构。
#[derive(Debug, Clone)]
pub struct ThumbnailRow {
    pub asset_id: String,
    pub size_type: String,
    pub width: i32,
    pub height: i32,
    pub format: String,
    pub file_path: String,
}
