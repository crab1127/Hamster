//! 虚拟文件夹契约（迭代 12）。
//!
//! 映射表只表达「归类」，不改 `assets.file_path`，也不触发 watch。

use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualFolderDTO {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    /// 直接成员数（不含子夹递归）。
    #[serde(default)]
    pub asset_count: i64,
}

/// 树节点：嵌套 `children`，侧栏一次拉完。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualFolderNodeDTO {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub asset_count: i64,
    pub children: Vec<VirtualFolderNodeDTO>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateVirtualFolderRequest {
    pub name: String,
    pub parent_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateVirtualFolderRequest {
    pub name: Option<String>,
    /// 缺省 = 不改；`null` = 挪到根；字符串 = 新父节点。
    #[serde(default, deserialize_with = "deserialize_optional_parent")]
    pub parent_id: Option<Option<String>>,
}

fn deserialize_optional_parent<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    // 字段出现时：null → Some(None)，"id" → Some(Some(id))
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct VirtualFolderMembersRequest {
    pub asset_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualFolderMembersResponse {
    pub affected: i64,
    pub skipped: i64,
}
