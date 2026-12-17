//! 虚拟文件夹契约（迭代 12）。
//!
//! 树结构整份读写；成员映射另走 members 写接口，搜索靠 `asset_folder_members`。
//! `Create*` / `Update*` / `Move*` 仅供服务端内部与测试；HTTP 已收成整树 PUT。

use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualFolderDTO {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub name: String,
    /// 同级内的手动顺序（越小越前）。旧数据没有该字段时按 0 处理，退化为按名称排。
    #[serde(default)]
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// 直接成员数（不含子夹递归）。
    #[serde(default)]
    pub asset_count: i64,
}

/// 树节点：嵌套 `children`，侧栏一次拉完。不含成员列表。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualFolderNodeDTO {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub asset_count: i64,
    #[serde(default)]
    pub children: Vec<VirtualFolderNodeDTO>,
}

/// `GET/PUT /api/virtual-folders/tree`：整棵树 + 文档级 `updated_at`（乐观锁）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualFolderTreeDTO {
    pub updated_at: String,
    pub tree: Vec<VirtualFolderNodeDTO>,
}

/// 整树替换；`updated_at` 必须等于当前文档版本，否则 409。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PutVirtualFolderTreeRequest {
    pub updated_at: String,
    pub tree: Vec<VirtualFolderNodeDTO>,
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
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MoveVirtualFolderRequest {
    #[serde(default, deserialize_with = "deserialize_optional_parent")]
    pub parent_id: Option<Option<String>>,
    pub index: Option<i64>,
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
