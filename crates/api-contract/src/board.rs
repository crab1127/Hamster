//! 画布（Board）：手动摆放的节点 + 它们之间的连线。
//!
//! 节点模型对齐 Obsidian Canvas / JSON Canvas：
//! `type` 只有 `text` / `file` / `link` / `group` 四值，坐标与尺寸都显式存储，
//! 服务端不做任何自动布局。`file` / `link` 节点通过 `asset_id` 引用素材，
//! `text` 节点只活在画布里（不产生素材），`group` 节点的 `text` 当标签用。
//!
//! 持久化：整张画布的 nodes + edges 存在 `boards.content`（JSON），不分表。
//! 素材本身不感知自己出现在哪张画布，删除画布不影响素材。

use serde::{Deserialize, Serialize};

/// 节点类型白名单：只这四种，加新类型一律先改这里与 content JSON 约定。
pub const BOARD_NODE_TYPES: [&str; 4] = ["text", "file", "link", "group"];

/// 连线锚点：节点四条边，空表示由前端自动选最近的边。
pub const BOARD_EDGE_SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
/// 连线端点样式：实心箭头或无。
pub const BOARD_EDGE_ENDS: [&str; 2] = ["none", "arrow"];

/// 空画布 content 的默认值（序列化后写入 DB）。
pub const EMPTY_BOARD_CONTENT_JSON: &str = r#"{"nodes":[],"edges":[]}"#;

/// 画布摘要（列表用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardDTO {
    pub id: String,
    pub name: String,
    /// 画板描述，可空串。
    #[serde(default)]
    pub description: String,
    /// 节点数量（不含 group 分组框），列表卡片展示。
    pub item_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// 节点引用的素材摘要：画布渲染用，避免前端按 id 逐个再查一次。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardAssetSummary {
    pub id: String,
    pub file_name: String,
    /// file / link / text（对应素材的 `asset_kind`）。
    pub kind: String,
    pub extension: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub has_thumbnail: bool,
    pub source_url: Option<String>,
}

/// 存进 `boards.content` 的画布文档（nodes + edges）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct BoardContent {
    pub nodes: Vec<BoardContentNode>,
    pub edges: Vec<BoardContentEdge>,
}

/// content JSON 里的节点：用 `asset_id` 引用素材，读出时再 hydrate 成摘要。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardContentNode {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub z: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// content JSON 里的连线。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardContentEdge {
    pub id: String,
    pub source_node_id: String,
    pub target_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_side: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_side: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// 画布节点（API 出站）：`text` / `file` / `link` / `group` 之一。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardNodeDTO {
    pub id: String,
    /// 序列化成 `type`，与 JSON Canvas 的字段名一致，方便将来直接导出 `.canvas`。
    #[serde(rename = "type")]
    pub node_type: String,
    /// `type=text` 是正文；`type=group` 是分组标签；其余为空。
    pub text: Option<String>,
    /// `type=file` / `type=link` 才带；text / group 为 null。
    pub asset: Option<BoardAssetSummary>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i64,
    pub color: Option<String>,
}

/// 连线：两个节点之间的关系。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardEdgeDTO {
    pub id: String,
    pub source_node_id: String,
    pub target_node_id: String,
    /// top / right / bottom / left，空则前端自动选边。
    pub from_side: Option<String>,
    pub to_side: Option<String>,
    /// none / arrow。
    pub from_end: Option<String>,
    pub to_end: Option<String>,
    pub label: Option<String>,
    pub color: Option<String>,
}

/// 画布详情：摘要 + 节点 + 连线，一次拿全。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardDetailDTO {
    pub board: BoardDTO,
    pub nodes: Vec<BoardNodeDTO>,
    pub edges: Vec<BoardEdgeDTO>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateBoardRequest {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateBoardRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    /// 整份画布 JSON（nodes + edges）；传了就整表替换 content。
    pub content: Option<BoardContent>,
}

/// 新建节点：text 传 text、file/link 传 asset_id、group 可用 text 当标签。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateBoardNodeRequest {
    #[serde(rename = "type")]
    pub node_type: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub asset_id: Option<String>,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub height: Option<f64>,
    #[serde(default)]
    pub color: Option<String>,
}

/// 改节点：字段全可选。`text: Some("")` 表示清空正文（`None` 才是不改）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateBoardNodeRequest {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub text: Option<String>,
    pub color: Option<String>,
    pub z: Option<i64>,
}

/// 从素材批量导入为节点：已在本画布里的素材会被忽略（幂等）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ImportBoardNodesRequest {
    pub asset_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateBoardEdgeRequest {
    pub source_node_id: String,
    pub target_node_id: String,
    #[serde(default)]
    pub from_side: Option<String>,
    #[serde(default)]
    pub to_side: Option<String>,
    #[serde(default)]
    pub from_end: Option<String>,
    #[serde(default)]
    pub to_end: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
}
