//! 画布：手动摆放的节点（text / file / link / group）+ 它们之间的连线。
//!
//! 与「智能合集」的关键区别：这里**不存筛选条件**，节点是用户显式放上去的，
//! 坐标与尺寸由用户拖动决定。整张画布序列化在 `boards.content`（JSON），
//! 不分 `board_nodes` / `board_edges` 表。
//!
//! 写操作一律走 `Db::write`；节点坐标拖动是改 content 里对应节点再写回，
//! 避免前端的本地编辑状态被打断。

use hdm_api_contract::{
    BoardAssetSummary, BoardContent, BoardContentEdge, BoardContentNode, BoardDTO, BoardDetailDTO,
    BoardEdgeDTO, BoardNodeDTO, CreateBoardEdgeRequest, CreateBoardNodeRequest, CreateBoardRequest,
    ImportBoardNodesRequest, UpdateBoardNodeRequest, UpdateBoardRequest, BOARD_EDGE_ENDS,
    BOARD_EDGE_SIDES, BOARD_NODE_TYPES, EMPTY_BOARD_CONTENT_JSON,
};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

#[derive(Debug, FromRow)]
struct BoardRow {
    id: String,
    name: String,
    description: String,
    content: String,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, FromRow)]
struct AssetSummaryRow {
    id: String,
    file_name: String,
    asset_kind: String,
    extension: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    has_thumbnail: i64,
    source_url: Option<String>,
}

fn normalize_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(ApiError::InvalidRequest("画布名称不能为空".to_string()));
    }
    Ok(name.to_string())
}

fn normalize_description(raw: Option<&str>) -> String {
    raw.unwrap_or("").trim().to_string()
}

/// 节点的默认尺寸（用户没传时用）：与前端各类型的初始观感对齐。
fn default_size(node_type: &str) -> (f64, f64) {
    match node_type {
        "text" => (240.0, 120.0),
        "group" => (320.0, 200.0),
        "link" => (240.0, 140.0),
        _ => (172.0, 148.0),
    }
}

fn parse_content(raw: &str) -> Result<BoardContent, ApiError> {
    if raw.trim().is_empty() {
        return Ok(BoardContent::default());
    }
    serde_json::from_str(raw).map_err(|err| {
        ApiError::Internal(anyhow::anyhow!("画布 content JSON 损坏: {err}"))
    })
}

fn serialize_content(content: &BoardContent) -> Result<String, ApiError> {
    serde_json::to_string(content)
        .map_err(|err| ApiError::Internal(anyhow::anyhow!("序列化画布 content 失败: {err}")))
}

fn item_count(content: &BoardContent) -> i64 {
    content
        .nodes
        .iter()
        .filter(|n| n.node_type != "group")
        .count() as i64
}

fn to_dto(row: &BoardRow, content: &BoardContent) -> BoardDTO {
    BoardDTO {
        id: row.id.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        item_count: item_count(content),
        created_at: row.created_at.clone(),
        updated_at: row.updated_at.clone(),
    }
}

fn edge_dto(edge: &BoardContentEdge) -> BoardEdgeDTO {
    BoardEdgeDTO {
        id: edge.id.clone(),
        source_node_id: edge.source_node_id.clone(),
        target_node_id: edge.target_node_id.clone(),
        from_side: edge.from_side.clone(),
        to_side: edge.to_side.clone(),
        from_end: edge.from_end.clone(),
        to_end: edge.to_end.clone(),
        label: edge.label.clone(),
        color: edge.color.clone(),
    }
}

fn validate_optional_enum(
    value: Option<&str>,
    allowed: &[&str],
    field: &str,
) -> Result<Option<String>, ApiError> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(v) => {
            if allowed.contains(&v) {
                Ok(Some(v.to_string()))
            } else {
                Err(ApiError::InvalidRequest(format!("{field} 取值非法：{v}")))
            }
        }
    }
}

const BOARD_SELECT: &str =
    "SELECT id, name, description, content, created_at, updated_at FROM boards";

async fn fetch_board_row(db: &Db, id: &str) -> Result<BoardRow, ApiError> {
    sqlx::query_as::<_, BoardRow>(&format!("{BOARD_SELECT} WHERE id = ?"))
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?
        .ok_or(ApiError::BoardNotFound)
}

async fn load_asset_map(
    db: &Db,
    asset_ids: &[String],
) -> Result<std::collections::HashMap<String, BoardAssetSummary>, ApiError> {
    let mut map = std::collections::HashMap::new();
    if asset_ids.is_empty() {
        return Ok(map);
    }

    // SQLite 参数数量有限；画布节点通常不多，逐个查也够用，批量 IN 更省往返。
    let placeholders = std::iter::repeat_n("?", asset_ids.len())
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT a.id, a.file_name, a.asset_kind, a.extension,
                a.width, a.height,
                (a.thumbnail_path IS NOT NULL AND a.thumbnail_path <> '') AS has_thumbnail,
                a.source_url
         FROM assets a
         WHERE a.deleted_at IS NULL AND a.id IN ({placeholders})"
    );
    let mut query = sqlx::query_as::<_, AssetSummaryRow>(&sql);
    for id in asset_ids {
        query = query.bind(id);
    }
    let rows = query
        .fetch_all(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    for row in rows {
        map.insert(
            row.id.clone(),
            BoardAssetSummary {
                id: row.id,
                file_name: row.file_name,
                kind: row.asset_kind,
                extension: row.extension,
                width: row.width,
                height: row.height,
                has_thumbnail: row.has_thumbnail != 0,
                source_url: row.source_url,
            },
        );
    }
    Ok(map)
}

async fn hydrate_nodes(
    db: &Db,
    content: &BoardContent,
) -> Result<Vec<BoardNodeDTO>, ApiError> {
    let asset_ids: Vec<String> = content
        .nodes
        .iter()
        .filter_map(|n| n.asset_id.clone())
        .collect();
    let assets = load_asset_map(db, &asset_ids).await?;

    let mut nodes = Vec::with_capacity(content.nodes.len());
    for node in &content.nodes {
        // 素材被软删：file/link 节点不再渲染（与旧 SQL join 行为一致）。
        let asset = match node.asset_id.as_ref() {
            Some(id) => match assets.get(id) {
                Some(summary) => Some(summary.clone()),
                None => continue,
            },
            None => None,
        };
        nodes.push(BoardNodeDTO {
            id: node.id.clone(),
            node_type: node.node_type.clone(),
            text: node.text.clone(),
            asset,
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
            z: node.z,
            color: node.color.clone(),
        });
    }
    Ok(nodes)
}

async fn save_content(
    db: &Db,
    board_id: &str,
    content: &BoardContent,
    now: &str,
) -> Result<(), ApiError> {
    let json = serialize_content(content)?;
    let board = board_id.to_string();
    let bind_now = now.to_string();
    db.write(move |pool| async move {
        sqlx::query("UPDATE boards SET content = ?, updated_at = ? WHERE id = ?")
            .bind(&json)
            .bind(&bind_now)
            .bind(&board)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;
    Ok(())
}

/// 列表：摘要 + 节点数；最近更新的排前面。
pub async fn list_boards(db: &Db) -> anyhow::Result<Vec<BoardDTO>> {
    let rows = sqlx::query_as::<_, BoardRow>(&format!(
        "{BOARD_SELECT} ORDER BY updated_at DESC, id"
    ))
    .fetch_all(db.pool())
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let content = parse_content(&row.content).unwrap_or_default();
        out.push(to_dto(&row, &content));
    }
    Ok(out)
}

async fn get_board(db: &Db, id: &str) -> Result<(BoardRow, BoardContent), ApiError> {
    let row = fetch_board_row(db, id).await?;
    let content = parse_content(&row.content)?;
    Ok((row, content))
}

/// 画布详情：摘要 + 节点 + 连线，一次拿全，前端不用拼三个请求。
pub async fn get_board_detail(db: &Db, id: &str) -> Result<BoardDetailDTO, ApiError> {
    let (row, content) = get_board(db, id).await?;
    let nodes = hydrate_nodes(db, &content).await?;
    // 悬空连线（端点节点已因素材软删被过滤）一并丢掉，避免前端画到空气里。
    let visible: std::collections::HashSet<&str> =
        nodes.iter().map(|n| n.id.as_str()).collect();
    let edges = content
        .edges
        .iter()
        .filter(|e| {
            visible.contains(e.source_node_id.as_str())
                && visible.contains(e.target_node_id.as_str())
        })
        .map(edge_dto)
        .collect();
    Ok(BoardDetailDTO {
        board: to_dto(&row, &content),
        nodes,
        edges,
    })
}

pub async fn create_board(db: &Db, request: CreateBoardRequest) -> Result<BoardDTO, ApiError> {
    let name = normalize_name(&request.name)?;
    let description = normalize_description(request.description.as_deref());
    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();

    let insert_id = id.clone();
    let insert_name = name.clone();
    let insert_description = description.clone();
    let insert_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query(
            "INSERT INTO boards (id, name, description, content, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&insert_id)
        .bind(&insert_name)
        .bind(&insert_description)
        .bind(EMPTY_BOARD_CONTENT_JSON)
        .bind(&insert_now)
        .bind(&insert_now)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

    Ok(BoardDTO {
        id,
        name,
        description,
        item_count: 0,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn update_board(
    db: &Db,
    id: &str,
    request: UpdateBoardRequest,
) -> Result<BoardDTO, ApiError> {
    let (row, mut content) = get_board(db, id).await?;
    let name = match request.name.as_deref() {
        Some(raw) => normalize_name(raw)?,
        None => row.name.clone(),
    };
    let description = match request.description.as_deref() {
        Some(raw) => normalize_description(Some(raw)),
        None => row.description.clone(),
    };
    if let Some(next) = request.content {
        content = next;
    }

    let now = now_rfc3339();
    let json = serialize_content(&content)?;
    let update_id = id.to_string();
    let bind_name = name.clone();
    let bind_description = description.clone();
    let bind_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE boards SET name = ?, description = ?, content = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&bind_name)
        .bind(&bind_description)
        .bind(&json)
        .bind(&bind_now)
        .bind(&update_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

    Ok(BoardDTO {
        id: id.to_string(),
        name,
        description,
        item_count: item_count(&content),
        created_at: row.created_at,
        updated_at: now,
    })
}

/// 删除画布：content 随行删除；素材本身不受影响。
pub async fn delete_board(db: &Db, id: &str) -> Result<(), ApiError> {
    let id = id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM boards WHERE id = ?")
            .bind(&id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;
    Ok(())
}

fn find_node_mut<'a>(
    content: &'a mut BoardContent,
    node_id: &str,
) -> Result<&'a mut BoardContentNode, ApiError> {
    content
        .nodes
        .iter_mut()
        .find(|n| n.id == node_id)
        .ok_or(ApiError::BoardNodeNotFound)
}

async fn node_to_dto(db: &Db, node: &BoardContentNode) -> Result<BoardNodeDTO, ApiError> {
    let asset = match node.asset_id.as_ref() {
        Some(asset_id) => {
            let map = load_asset_map(db, &[asset_id.clone()]).await?;
            map.get(asset_id).cloned()
        }
        None => None,
    };
    Ok(BoardNodeDTO {
        id: node.id.clone(),
        node_type: node.node_type.clone(),
        text: node.text.clone(),
        asset,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        z: node.z,
        color: node.color.clone(),
    })
}

/// 新建节点。
///
/// - `text`：正文直接写 `text`，不关联素材（这是「双击空白就写」的落点）。
/// - `file` / `link`：必须给 `asset_id`，且素材要可见；同一素材在同一画布
///   只能出现一次，重复时返回已有节点（幂等，前端手快不会报错）。
/// - `group`：`text` 当分组标签用。
pub async fn create_node(
    db: &Db,
    board_id: &str,
    request: CreateBoardNodeRequest,
) -> Result<BoardNodeDTO, ApiError> {
    let (_row, mut content) = get_board(db, board_id).await?;

    let node_type = request.node_type.trim().to_ascii_lowercase();
    if !BOARD_NODE_TYPES.contains(&node_type.as_str()) {
        return Err(ApiError::InvalidRequest(format!(
            "未知的节点类型：{}",
            request.node_type
        )));
    }

    let text = match node_type.as_str() {
        "text" => Some(request.text.unwrap_or_default()),
        "group" => request.text,
        _ => None,
    };

    let asset_id = match node_type.as_str() {
        "file" | "link" => {
            let id = request
                .asset_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| ApiError::InvalidRequest("文件/链接节点必须指定素材".to_string()))?
                .to_string();
            Some(id)
        }
        _ => None,
    };

    if let Some(asset) = asset_id.as_deref() {
        let alive: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM assets WHERE id = ? AND deleted_at IS NULL")
                .bind(asset)
                .fetch_optional(db.pool())
                .await
                .map_err(anyhow::Error::from)?;
        if alive.is_none() {
            return Err(ApiError::InvalidRequest("素材不存在或已删除".to_string()));
        }
        if let Some(existing) = content.nodes.iter().find(|n| n.asset_id.as_deref() == Some(asset))
        {
            return node_to_dto(db, existing).await;
        }
    }

    let (default_w, default_h) = default_size(&node_type);
    let node = BoardContentNode {
        id: Uuid::now_v7().to_string(),
        node_type,
        text,
        asset_id,
        x: request.x,
        y: request.y,
        width: request.width.unwrap_or(default_w),
        height: request.height.unwrap_or(default_h),
        z: 0,
        color: request.color,
    };
    let dto = node_to_dto(db, &node).await?;
    content.nodes.push(node);
    save_content(db, board_id, &content, &now_rfc3339()).await?;
    Ok(dto)
}

/// 改节点：坐标、尺寸、正文、层叠、颜色，字段全可选。
pub async fn update_node(
    db: &Db,
    board_id: &str,
    node_id: &str,
    request: UpdateBoardNodeRequest,
) -> Result<BoardNodeDTO, ApiError> {
    let (_row, mut content) = get_board(db, board_id).await?;
    let node = find_node_mut(&mut content, node_id)?;

    if let Some(x) = request.x {
        node.x = x;
    }
    if let Some(y) = request.y {
        node.y = y;
    }
    if let Some(width) = request.width {
        node.width = width;
    }
    if let Some(height) = request.height {
        node.height = height;
    }
    if let Some(z) = request.z {
        node.z = z;
    }
    if let Some(text) = request.text {
        node.text = Some(text);
    }
    if let Some(color) = request.color {
        node.color = Some(color);
    }

    let dto = node_to_dto(db, node).await?;
    save_content(db, board_id, &content, &now_rfc3339()).await?;
    Ok(dto)
}

/// 删节点：连带清掉它的连线，避免留下悬空的 edge。
pub async fn remove_node(db: &Db, board_id: &str, node_id: &str) -> Result<(), ApiError> {
    let (_row, mut content) = get_board(db, board_id).await?;
    let before = content.nodes.len();
    content.nodes.retain(|n| n.id != node_id);
    if content.nodes.len() == before {
        return Err(ApiError::BoardNodeNotFound);
    }
    content
        .edges
        .retain(|e| e.source_node_id != node_id && e.target_node_id != node_id);
    save_content(db, board_id, &content, &now_rfc3339()).await?;
    Ok(())
}

/// 从素材批量导入为节点：幂等，已在本画布里的素材跳过、坐标不被覆盖。
pub async fn import_nodes(
    db: &Db,
    board_id: &str,
    request: ImportBoardNodesRequest,
) -> Result<BoardDetailDTO, ApiError> {
    let (_row, mut content) = get_board(db, board_id).await?;

    let mut asset_ids: Vec<String> = request
        .asset_ids
        .into_iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect();
    asset_ids.sort();
    asset_ids.dedup();
    if asset_ids.is_empty() {
        return get_board_detail(db, board_id).await;
    }

    let mut index = content.nodes.len() as i64;
    for asset_id in asset_ids {
        if content
            .nodes
            .iter()
            .any(|n| n.asset_id.as_deref() == Some(asset_id.as_str()))
        {
            continue;
        }
        let kind: Option<String> = sqlx::query_scalar(
            "SELECT asset_kind FROM assets WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(&asset_id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
        let Some(kind) = kind else { continue };

        let node_type = if kind == "link" { "link" } else { "file" };
        let (w, h) = default_size(node_type);
        content.nodes.push(BoardContentNode {
            id: Uuid::now_v7().to_string(),
            node_type: node_type.to_string(),
            text: None,
            asset_id: Some(asset_id),
            x: (index % 5) as f64 * 240.0,
            y: (index / 5) as f64 * 200.0,
            width: w,
            height: h,
            z: index,
            color: None,
        });
        index += 1;
    }

    save_content(db, board_id, &content, &now_rfc3339()).await?;
    get_board_detail(db, board_id).await
}

/// 建连线：两端必须都在画布上；重复连线幂等。
pub async fn create_edge(
    db: &Db,
    board_id: &str,
    request: CreateBoardEdgeRequest,
) -> Result<BoardEdgeDTO, ApiError> {
    let (_row, mut content) = get_board(db, board_id).await?;

    let source = request.source_node_id.trim().to_string();
    let target = request.target_node_id.trim().to_string();
    if source.is_empty() || target.is_empty() {
        return Err(ApiError::InvalidRequest("连线两端不能为空".to_string()));
    }
    if source == target {
        return Err(ApiError::InvalidRequest("不能连到自己".to_string()));
    }

    let has_source = content.nodes.iter().any(|n| n.id == source);
    let has_target = content.nodes.iter().any(|n| n.id == target);
    if !has_source || !has_target {
        return Err(ApiError::InvalidRequest(
            "连线两端必须是画布上的节点".to_string(),
        ));
    }

    if let Some(existing) = content
        .edges
        .iter()
        .find(|e| e.source_node_id == source && e.target_node_id == target)
    {
        return Ok(edge_dto(existing));
    }

    let from_side = validate_optional_enum(request.from_side.as_deref(), &BOARD_EDGE_SIDES, "from_side")?
        .or_else(|| Some("right".to_string()));
    let to_side = validate_optional_enum(request.to_side.as_deref(), &BOARD_EDGE_SIDES, "to_side")?
        .or_else(|| Some("left".to_string()));
    let from_end = validate_optional_enum(request.from_end.as_deref(), &BOARD_EDGE_ENDS, "from_end")?
        .or_else(|| Some("none".to_string()));
    let to_end = validate_optional_enum(request.to_end.as_deref(), &BOARD_EDGE_ENDS, "to_end")?
        .or_else(|| Some("arrow".to_string()));

    let edge = BoardContentEdge {
        id: Uuid::now_v7().to_string(),
        source_node_id: source,
        target_node_id: target,
        from_side,
        to_side,
        from_end,
        to_end,
        label: request.label,
        color: request.color,
    };
    let dto = edge_dto(&edge);
    content.edges.push(edge);
    save_content(db, board_id, &content, &now_rfc3339()).await?;
    Ok(dto)
}

/// 删连线：幂等。
pub async fn delete_edge(db: &Db, board_id: &str, edge_id: &str) -> Result<(), ApiError> {
    let (_row, mut content) = get_board(db, board_id).await?;
    content.edges.retain(|e| e.id != edge_id);
    save_content(db, board_id, &content, &now_rfc3339()).await?;
    Ok(())
}
