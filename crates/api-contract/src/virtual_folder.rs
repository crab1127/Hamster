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
    /// 同级内的手动顺序（越小越前）。旧数据没有该字段时按 0 处理，退化为按名称排。
    #[serde(default)]
    pub sort_order: i64,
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
    #[serde(default)]
    pub sort_order: i64,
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

/// 移动 / 排序：把节点挂到 `parent_id` 下（缺省=不改父级）的第 `index` 位。
///
/// `index` 缺省 = 放到末尾。服务端会把目标父级下的兄弟重排成 `0..n`，
/// 所以前端不需要自己维护序号，只要给“想插到第几个”。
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
