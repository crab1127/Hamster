//! 画布：手动摆放的节点（text / file / link / group）+ 它们之间的连线。
//!
//! 整张画布序列化在 `boards.content`（JSON）。对外只暴露画板级 CRUD；
//! 节点/边由前端改完后经 `PATCH /api/boards/{id}` 的 `content` 整份写回。

use hdm_api_contract::{
    AssetBoardRefDTO, BoardAssetSummary, BoardContent, BoardContentEdge, BoardDTO, BoardDetailDTO,
    BoardEdgeDTO, BoardNodeDTO, CreateBoardRequest, UpdateBoardRequest,
    EMPTY_BOARD_CONTENT_JSON,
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

fn parse_content(raw: &str) -> Result<BoardContent, ApiError> {
    if raw.trim().is_empty() {
        return Ok(BoardContent::default());
    }
    serde_json::from_str(raw)
        .map_err(|err| ApiError::Internal(anyhow::anyhow!("画布 content JSON 损坏: {err}")))
}

fn serialize_content(content: &BoardContent) -> Result<String, ApiError> {
    serde_json::to_string(content)
        .map_err(|err| ApiError::Internal(anyhow::anyhow!("序列化画布 content 失败: {err}")))
}

fn item_count(content: &BoardContent) -> i64 {
    content
        .nodes
        .iter()
        .filter(|n| n.node_type != "group" && n.node_type != "shape")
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
        from_point: edge.from_point.clone(),
        to_point: edge.to_point.clone(),
        kind: edge.kind.clone(),
        style: edge.style.clone(),
        stroke_width: edge.stroke_width,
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

async fn hydrate_nodes(db: &Db, content: &BoardContent) -> Result<Vec<BoardNodeDTO>, ApiError> {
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
            variant: node.variant.clone(),
            shape_kind: node.shape_kind.clone(),
            fill: node.fill.clone(),
            stroke: node.stroke.clone(),
            stroke_width: node.stroke_width,
            locked: node.locked,
        });
    }
    Ok(nodes)
}

/// 列表：摘要 + 节点数；最近更新的排前面。
pub async fn list_boards(db: &Db) -> anyhow::Result<Vec<BoardDTO>> {
    let rows =
        sqlx::query_as::<_, BoardRow>(&format!("{BOARD_SELECT} ORDER BY updated_at DESC, id"))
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
    // 悬空连线（挂接的节点已因素材软删被过滤）一并丢掉；自由箭头的空端点不参与判定。
    let visible: std::collections::HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let edges = content
        .edges
        .iter()
        .filter(|e| {
            let source_ok = e
                .source_node_id
                .as_ref()
                .is_none_or(|id| visible.contains(id.as_str()));
            let target_ok = e
                .target_node_id
                .as_ref()
                .is_none_or(|id| visible.contains(id.as_str()));
            source_ok && target_ok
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

/// 反查素材出现在哪些画布的哪些节点上：扫 boards.content，不额外维护镜像表。
pub async fn asset_board_refs(
    db: &Db,
    asset_id: &str,
) -> anyhow::Result<Vec<AssetBoardRefDTO>> {
    let rows =
        sqlx::query_as::<_, BoardRow>(&format!("{BOARD_SELECT} ORDER BY updated_at DESC, id"))
            .fetch_all(db.pool())
            .await?;
    let mut refs = Vec::new();
    for row in rows {
        let content = parse_content(&row.content).unwrap_or_default();
        for node in content.nodes {
            if node.asset_id.as_deref() == Some(asset_id) {
                refs.push(AssetBoardRefDTO {
                    board_id: row.id.clone(),
                    board_name: row.name.clone(),
                    node_id: node.id.clone(),
                    node_type: node.node_type.clone(),
                });
            }
        }
    }
    Ok(refs)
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
