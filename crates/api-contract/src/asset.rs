use serde::{Deserialize, Serialize};

use crate::{SortField, SortOrder, TagDTO};

/// 素材完整信息。`file_path` 是本地工具需要的字段；缩略图接口不返回磁盘路径。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetDTO {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    /// 音频采样率（Hz）；图片/视频为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<i32>,
    /// 音频声道数；图片/视频为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channels: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_dominant: Option<String>,
    /// Top 5 调色板，元素是小写 `#rrggbb`；没提取过时为空数组。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub color_palette: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_source: Option<String>,
    /// 采集下载的原始链接（`http` / `https`）；手动导入的素材没有来源。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    /// 1–5 星；未评分时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<i32>,
    /// 用户备注 / 描述；空则省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub usage_status: i32,
    pub tags: Vec<TagDTO>,
    /// 项目 ID 列表。
    pub projects: Vec<String>,
    pub has_thumbnail: bool,
    pub created_at: String,
    pub updated_at: String,
    /// 软删除时间；未删除时省略。回收站列表会带上。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
    /// 语义检索命中分数：L2 归一后的点积（≈余弦相似度），越大越相似。
    ///
    /// 只由 `/api/search` 的语义分支（`semantic_query` / `similar_to_asset_id`）填充，
    /// 列表、详情、回收站等接口一律省略——跨引擎（clip / text）的分数不可比（D-059）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetListResponse {
    pub items: Vec<AssetDTO>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

/// 缩略图尺寸。三档都由服务端预生成，前端按容器大小选。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThumbnailSize {
    Small,
    #[default]
    Medium,
    Large,
}

impl ThumbnailSize {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Small => "small",
            Self::Medium => "medium",
            Self::Large => "large",
        }
    }

    /// 最长边像素。
    pub const fn max_edge(self) -> u32 {
        match self {
            Self::Small => 128,
            Self::Medium => 256,
            Self::Large => 512,
        }
    }

    pub const fn all() -> [Self; 3] {
        [Self::Small, Self::Medium, Self::Large]
    }
}

/// `GET /api/assets` 的查询参数。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AssetListQuery {
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub sort: Option<SortField>,
    pub order: Option<SortOrder>,
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateAssetRequest {
    pub usage_status: Option<i32>,
    pub platform_source: Option<String>,
    /// 传空串 = 清空。
    pub description: Option<String>,
    /// 采集来源链接；传空串 = 清空，非 `http(s)` 前缀会被拒（400 `INVALID_FILTER`）。
    pub source_url: Option<String>,
    /// 1–5；传 0 = 清除评分。
    pub rating: Option<i32>,
}

// ============ 批量操作 ============

/// 批量动作。未知取值会让请求体解析失败（400 `INVALID_REQUEST`），不做静默回落。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatchAction {
    AddTags,
    RemoveTags,
    Delete,
    Update,
}

/// `POST /api/assets/batch` 请求体。
///
/// 字段按动作取用：`tag_ids` 只给打标/移标，`usage_status`/`platform_source` 只给 update，
/// `delete_file` 只给 delete。多传的字段会被忽略，不算错误。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchRequest {
    pub action: BatchAction,
    /// 上限 500：前端“全选”可能上万条，一次事务会长时间锁库。
    pub asset_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_status: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delete_file: Option<bool>,
}

/// `affected` 是真正发生变更的行数，`skipped` 是请求里不存在/已软删的素材数。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchResponse {
    pub affected: i64,
    pub skipped: i64,
}

// ============ 重复检测 ============

/// 一组 `full_hash` 相同的素材。`items` 至少 2 条，最多 10 条（防止单组过大）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub full_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<i64>,
    pub items: Vec<AssetDTO>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateListResponse {
    pub groups: Vec<DuplicateGroup>,
    /// 全部重复组数（不只是本页）。
    pub total_groups: i64,
    /// 每组多出来的副本占用字节数之和。
    pub wasted_bytes: i64,
}
