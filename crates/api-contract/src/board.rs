//! 画布（Board）：手动摆放的节点 + 它们之间的连线与标注。
//!
//! 节点模型对齐 Obsidian Canvas / JSON Canvas：
//! `text` / `file` / `link` / `group` 四值与规范一致，另扩 `shape` 承载矩形、
//! 椭圆等标注图形；坐标与尺寸都显式存储，服务端不做任何自动布局。
//! `file` / `link` 节点通过 `asset_id` 引用素材（同一素材可出现多次），
//! `text` 节点只活在画布里（不产生素材），`group` 节点的 `text` 当标签用。
//!
//! 持久化：整张画布的 nodes + edges 存在 `boards.content`（JSON），不分表。
//! 素材本身不感知自己出现在哪张画布，删除画布不影响素材。

use serde::{Deserialize, Serialize};

/// 节点类型白名单：前四值对齐 JSON Canvas，`shape` 是标注图形扩展。
pub const BOARD_NODE_TYPES: [&str; 5] = ["text", "file", "link", "group", "shape"];
/// 连线锚点：节点四条边，空表示由前端自动选最近的边。
pub const BOARD_EDGE_SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
/// 连线端点样式：实心箭头或无。
pub const BOARD_EDGE_ENDS: [&str; 2] = ["none", "arrow"];

/// 空画布 content 的默认值（序列化后写入 DB）。
pub const EMPTY_BOARD_CONTENT_JSON: &str = r#"{"nodes":[],"edges":[]}"#;

/// 自由端点坐标：自由箭头允许两端不挂节点。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BoardPoint {
    pub x: f64,
    pub y: f64,
}

/// 画布摘要（列表用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardDTO {
    pub id: String,
    pub name: String,
    /// 画板描述，可空串。
    #[serde(default)]
    pub description: String,
    /// 节点数量（不含 group 分组框与 shape 标注图形），列表卡片展示。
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
    /// text 节点外观：card（默认卡片）/ note（便签）/ plain（无边框浮字）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    /// shape 节点形态：rect / ellipse / diamond。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
    #[serde(default)]
    pub locked: bool,
}

/// content JSON 里的连线：两端可以挂节点，也可以是自由坐标（自由箭头）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardContentEdge {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_node_id: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_point: Option<BoardPoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_point: Option<BoardPoint>,
    /// edge（默认，节点间连线）或 arrow（自由箭头）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// smoothstep（默认）/ straight / step。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
}

/// 画布节点（API 出站）：`text` / `file` / `link` / `group` / `shape` 之一。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardNodeDTO {
    pub id: String,
    /// 序列化成 `type`，与 JSON Canvas 的字段名一致，方便将来直接导出 `.canvas`。
    #[serde(rename = "type")]
    pub node_type: String,
    /// `type=text` 是正文；`type=group` 是分组标签；`type=shape` 是图形内文字；其余为空。
    pub text: Option<String>,
    /// `type=file` / `type=link` 才带；text / group / shape 为 null。
    pub asset: Option<BoardAssetSummary>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i64,
    pub color: Option<String>,
    pub variant: Option<String>,
    pub shape_kind: Option<String>,
    pub fill: Option<String>,
    pub stroke: Option<String>,
    pub stroke_width: Option<f64>,
    pub locked: bool,
}

/// 连线：两个节点之间的关系，或两端自由的标注箭头。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardEdgeDTO {
    pub id: String,
    pub source_node_id: Option<String>,
    pub target_node_id: Option<String>,
    /// top / right / bottom / left，空则前端自动选边。
    pub from_side: Option<String>,
    pub to_side: Option<String>,
    /// none / arrow。
    pub from_end: Option<String>,
    pub to_end: Option<String>,
    pub label: Option<String>,
    pub color: Option<String>,
    pub from_point: Option<BoardPoint>,
    pub to_point: Option<BoardPoint>,
    pub kind: Option<String>,
    pub style: Option<String>,
    pub stroke_width: Option<f64>,
}

/// 画布详情：摘要 + 节点 + 连线，一次拿全。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardDetailDTO {
    pub board: BoardDTO,
    pub nodes: Vec<BoardNodeDTO>,
    pub edges: Vec<BoardEdgeDTO>,
}

/// 素材反查画布引用：一个素材在同一张画布可能出现多次。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetBoardRefDTO {
    pub board_id: String,
    pub board_name: String,
    pub node_id: String,
    pub node_type: String,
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
