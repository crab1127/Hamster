use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagDTO {
    pub id: String,
    pub name: String,
    pub color: String,
    /// 挂在活跃素材上的关联数；列表接口填充，其它场景默认 0。
    #[serde(default)]
    pub asset_count: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateTagRequest {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateTagRequest {
    pub name: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AttachTagsRequest {
    pub tag_ids: Vec<String>,
}

/// 把 source 标签上的素材关联迁到 target，然后删除 source 标签。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MergeTagsRequest {
    pub source_ids: Vec<String>,
    pub target_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeTagsResponse {
    /// 新写入的关联行数（已有 target 关联的会跳过）。
    pub moved: i64,
    /// 实际删除的 source 标签数。
    pub deleted_sources: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClearTagAssociationsResponse {
    /// 清除的关联行数。
    pub cleared: i64,
}
