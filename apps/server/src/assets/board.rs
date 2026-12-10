//! 画布：手动摆放的节点（text / file / link / group）+ 它们之间的连线。
//!
//! 与「智能合集」的关键区别：这里**不存筛选条件**，节点是用户显式放上去的，
//! 坐标与尺寸由用户拖动决定。读取时直接查 `board_nodes`，不做实时求值。
//!
//! 写操作一律走 `Db::write`，事务在闭包内 `pool.begin()`；节点坐标拖动只是
//! `UPDATE`，不重建节点，避免前端的本地编辑状态被打断。

use hdm_api_contract::{
    BoardAssetSummary, BoardDTO, BoardDetailDTO, BoardEdgeDTO, BoardNodeDTO,
    CreateBoardEdgeRequest, CreateBoardNodeRequest, CreateBoardRequest, ImportBoardNodesRequest,
    UpdateBoardNodeRequest, UpdateBoardRequest, BOARD_EDGE_ENDS, BOARD_EDGE_SIDES,
    BOARD_NODE_TYPES,
};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

#[derive(Debug, FromRow)]
struct BoardRow {
    id: String,
    name: String,
    item_count: i64,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, FromRow)]
struct BoardNodeRow {
    id: String,
    node_type: String,
    text: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    z: i64,
    color: Option<String>,
    asset_id: Option<String>,
    file_name: Option<String>,
    asset_kind: Option<String>,
    extension: Option<String>,
    asset_width: Option<i64>,
    asset_height: Option<i64>,
    has_thumbnail: Option<i64>,
    source_url: Option<String>,
}

#[derive(Debug, FromRow)]
struct BoardEdgeRow {
    id: String,
    source_node_id: String,
    target_node_id: String,
    from_side: Option<String>,
    to_side: Option<String>,
    from_end: Option<String>,
    to_end: Option<String>,
    label: Option<String>,
    color: Option<String>,
}

fn normalize_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(ApiError::InvalidRequest("画布名称不能为空".to_string()));
    }
    Ok(name.to_string())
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

fn to_dto(row: BoardRow) -> BoardDTO {
    BoardDTO {
        id: row.id,
        name: row.name,
        item_count: row.item_count,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn node_dto(row: BoardNodeRow) -> BoardNodeDTO {
    // file / link 节点才有素材；素材被软删的行已经在 SQL 层过滤掉，
    // 走到这里 asset_id 为空的只可能是 text / group。
    let asset = match (row.asset_id, row.file_name) {
        (Some(id), Some(file_name)) => Some(BoardAssetSummary {
            id,
            file_name,
            kind: row.asset_kind.unwrap_or_default(),
            extension: row.extension,
            width: row.asset_width,
            height: row.asset_height,
            has_thumbnail: row.has_thumbnail.unwrap_or(0) != 0,
            source_url: row.source_url,
        }),
        _ => None,
    };

    BoardNodeDTO {
        id: row.id,
        node_type: row.node_type,
        text: row.text,
        asset,
        x: row.x,
        y: row.y,
        width: row.width,
        height: row.height,
        z: row.z,
        color: row.color,
    }
}

fn edge_dto(row: BoardEdgeRow) -> BoardEdgeDTO {
    BoardEdgeDTO {
        id: row.id,
        source_node_id: row.source_node_id,
        target_node_id: row.target_node_id,
        from_side: row.from_side,
        to_side: row.to_side,
        from_end: row.from_end,
        to_end: row.to_end,
        label: row.label,
        color: row.color,
    }
}

/// 列表：摘要 + 节点数；最近更新的排前面。
/// `item_count` 只统计可见节点、且不含 group 分组框（它不是「内容」）。
const BOARD_LIST_SQL: &str = "
    SELECT b.id, b.name,
           (SELECT COUNT(*) FROM board_nodes n
              LEFT JOIN assets a ON a.id = n.asset_id AND a.deleted_at IS NULL
             WHERE n.board_id = b.id
               AND n.type <> 'group'
               AND (n.asset_id IS NULL OR a.id IS NOT NULL)) AS item_count,
           b.created_at, b.updated_at
    FROM boards b
    ORDER BY b.updated_at DESC, b.id
";

const BOARD_ONE_SQL: &str = "
    SELECT b.id, b.name,
           (SELECT COUNT(*) FROM board_nodes n
              LEFT JOIN assets a ON a.id = n.asset_id AND a.deleted_at IS NULL
             WHERE n.board_id = b.id
               AND n.type <> 'group'
               AND (n.asset_id IS NULL OR a.id IS NOT NULL)) AS item_count,
           b.created_at, b.updated_at
    FROM boards b
    WHERE b.id = ?
";

/// 节点 + 素材摘要：一次 join 拿全，前端不用按 id 再查。
/// `deleted_at IS NULL` 与列表的可见性约定一致：素材被软删就不渲染它。
const BOARD_NODE_SELECT: &str = "
    SELECT n.id, n.type AS node_type, n.text, n.x, n.y, n.width, n.height, n.z, n.color,
           a.id AS asset_id, a.file_name, a.asset_kind, a.extension,
           a.width AS asset_width, a.height AS asset_height,
           EXISTS(SELECT 1 FROM thumbnails t WHERE t.asset_id = a.id) AS has_thumbnail,
           a.source_url
    FROM board_nodes n
    LEFT JOIN assets a ON a.id = n.asset_id AND a.deleted_at IS NULL
";

pub async fn list_boards(db: &Db) -> anyhow::Result<Vec<BoardDTO>> {
    let rows = sqlx::query_as::<_, BoardRow>(BOARD_LIST_SQL)
        .fetch_all(db.pool())
        .await?;
    Ok(rows.into_iter().map(to_dto).collect())
}

async fn get_board(db: &Db, id: &str) -> Result<BoardDTO, ApiError> {
    let row = sqlx::query_as::<_, BoardRow>(BOARD_ONE_SQL)
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?
        .ok_or(ApiError::BoardNotFound)?;
    Ok(to_dto(row))
}

/// 画布详情：摘要 + 节点 + 连线，一次拿全，前端不用拼三个请求。
pub async fn get_board_detail(db: &Db, id: &str) -> Result<BoardDetailDTO, ApiError> {
    let board = get_board(db, id).await?;
    let nodes = load_nodes(db, id).await?;
    let edges = load_edges(db, id).await?;
    Ok(BoardDetailDTO {
        board,
        nodes,
        edges,
    })
}

async fn load_nodes(db: &Db, board_id: &str) -> Result<Vec<BoardNodeDTO>, ApiError> {
    let rows = sqlx::query_as::<_, BoardNodeRow>(&format!(
        "{BOARD_NODE_SELECT}
         WHERE n.board_id = ?
           AND (n.asset_id IS NULL OR a.id IS NOT NULL)
         ORDER BY n.created_at, n.id"
    ))
    .bind(board_id)
    .fetch_all(db.pool())
    .await
    .map_err(anyhow::Error::from)?;
    Ok(rows.into_iter().map(node_dto).collect())
}

async fn load_edges(db: &Db, board_id: &str) -> Result<Vec<BoardEdgeDTO>, ApiError> {
    let rows = sqlx::query_as::<_, BoardEdgeRow>(
        "SELECT id, source_node_id, target_node_id,
                from_side, to_side, from_end, to_end, label, color
         FROM board_edges
         WHERE board_id = ? ORDER BY created_at, id",
    )
    .bind(board_id)
    .fetch_all(db.pool())
    .await
    .map_err(anyhow::Error::from)?;
    Ok(rows.into_iter().map(edge_dto).collect())
}

async fn load_node(db: &Db, board_id: &str, node_id: &str) -> Result<BoardNodeDTO, ApiError> {
    let row = sqlx::query_as::<_, BoardNodeRow>(&format!(
        "{BOARD_NODE_SELECT} WHERE n.board_id = ? AND n.id = ?"
    ))
    .bind(board_id)
    .bind(node_id)
    .fetch_optional(db.pool())
    .await
    .map_err(anyhow::Error::from)?
    .ok_or(ApiError::BoardNodeNotFound)?;
    Ok(node_dto(row))
}

pub async fn create_board(db: &Db, request: CreateBoardRequest) -> Result<BoardDTO, ApiError> {
    let name = normalize_name(&request.name)?;
    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();

    let insert_id = id.clone();
    let insert_name = name.clone();
    let insert_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query("INSERT INTO boards (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
            .bind(&insert_id)
            .bind(&insert_name)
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
    let current = get_board(db, id).await?;
    let name = match request.name.as_deref() {
        Some(raw) => normalize_name(raw)?,
        None => current.name,
    };

    let now = now_rfc3339();
    let update_id = id.to_string();
    let bind_name = name.clone();
    let bind_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query("UPDATE boards SET name = ?, updated_at = ? WHERE id = ?")
            .bind(&bind_name)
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
        item_count: current.item_count,
        created_at: current.created_at,
        updated_at: now,
    })
}

/// 删除画布：节点与连线由外键 `ON DELETE CASCADE` 一并清理；素材本身不受影响。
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
    let _ = get_board(db, board_id).await?;

    let node_type = request.node_type.trim().to_ascii_lowercase();
    if !BOARD_NODE_TYPES.contains(&node_type.as_str()) {
        return Err(ApiError::InvalidRequest(format!(
            "未知的节点类型：{}",
            request.node_type
        )));
    }

    // text 是正文，group 是标签；file / link 不写正文。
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
        // 幂等：同一素材已在画布上，直接返回已有节点，不新建。
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT id FROM board_nodes WHERE board_id = ? AND asset_id = ?",
        )
        .bind(board_id)
        .bind(asset)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
        if let Some(node_id) = existing {
            return load_node(db, board_id, &node_id).await;
        }
    }

    let (default_w, default_h) = default_size(&node_type);
    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let insert_id = id.clone();
    let board = board_id.to_string();
    let insert_type = node_type.clone();
    let insert_text = text;
    let insert_asset = asset_id;
    let x = request.x;
    let y = request.y;
    let width = request.width.unwrap_or(default_w);
    let height = request.height.unwrap_or(default_h);
    let color = request.color;
    let insert_now = now.clone();

    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;
        sqlx::query(
            "INSERT INTO board_nodes
             (id, board_id, type, text, asset_id, x, y, width, height, z, color,
              created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
        )
        .bind(&insert_id)
        .bind(&board)
        .bind(&insert_type)
        .bind(&insert_text)
        .bind(&insert_asset)
        .bind(x)
        .bind(y)
        .bind(width)
        .bind(height)
        .bind(&color)
        .bind(&insert_now)
        .bind(&insert_now)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE boards SET updated_at = ? WHERE id = ?")
            .bind(&insert_now)
            .bind(&board)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    })
    .await?;

    load_node(db, board_id, &id).await
}

/// 改节点：坐标、尺寸、正文、层叠、颜色，字段全可选。
///
/// 用 `COALESCE(?, col)` 而不是动态拼 SQL：传 `""` 会真的清空正文
/// （NULL 才表示「不改」），正好对上前端「删光文字」的语义。
pub async fn update_node(
    db: &Db,
    board_id: &str,
    node_id: &str,
    request: UpdateBoardNodeRequest,
) -> Result<BoardNodeDTO, ApiError> {
    let _ = get_board(db, board_id).await?;

    let board = board_id.to_string();
    let node = node_id.to_string();
    let now = now_rfc3339();
    let affected = db
        .write(move |pool| async move {
            let mut tx = pool.begin().await?;
            let result = sqlx::query(
                "UPDATE board_nodes SET
                   x = COALESCE(?, x),
                   y = COALESCE(?, y),
                   width = COALESCE(?, width),
                   height = COALESCE(?, height),
                   z = COALESCE(?, z),
                   text = COALESCE(?, text),
                   color = COALESCE(?, color),
                   updated_at = ?
                 WHERE board_id = ? AND id = ?",
            )
            .bind(request.x)
            .bind(request.y)
            .bind(request.width)
            .bind(request.height)
            .bind(request.z)
            .bind(request.text.as_deref())
            .bind(request.color.as_deref())
            .bind(&now)
            .bind(&board)
            .bind(&node)
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() > 0 {
                sqlx::query("UPDATE boards SET updated_at = ? WHERE id = ?")
                    .bind(&now)
                    .bind(&board)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            Ok(result.rows_affected())
        })
        .await?;

    if affected == 0 {
        return Err(ApiError::BoardNodeNotFound);
    }
    load_node(db, board_id, node_id).await
}

/// 删节点：连带清掉它的连线，避免留下悬空的 edge。
pub async fn remove_node(db: &Db, board_id: &str, node_id: &str) -> Result<(), ApiError> {
    let _ = get_board(db, board_id).await?;

    let board = board_id.to_string();
    let node = node_id.to_string();
    let now = now_rfc3339();
    let affected = db
        .write(move |pool| async move {
            let mut tx = pool.begin().await?;
            let result = sqlx::query("DELETE FROM board_nodes WHERE board_id = ? AND id = ?")
                .bind(&board)
                .bind(&node)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "DELETE FROM board_edges
                 WHERE board_id = ? AND (source_node_id = ? OR target_node_id = ?)",
            )
            .bind(&board)
            .bind(&node)
            .bind(&node)
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() > 0 {
                sqlx::query("UPDATE boards SET updated_at = ? WHERE id = ?")
                    .bind(&now)
                    .bind(&board)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            Ok(result.rows_affected())
        })
        .await?;

    if affected == 0 {
        return Err(ApiError::BoardNodeNotFound);
    }
    Ok(())
}

/// 从素材批量导入为节点：幂等，已在本画布里的素材跳过、坐标不被覆盖。
///
/// 新节点的初始坐标按「现有数量 + 网格」排布，避免全部叠在 (0,0)；
/// 之后由前端拖动再 `PATCH` 回真实坐标。
/// 链接素材导成 `link` 节点，其余（文件 / 摘录）导成 `file` 节点。
pub async fn import_nodes(
    db: &Db,
    board_id: &str,
    request: ImportBoardNodesRequest,
) -> Result<BoardDetailDTO, ApiError> {
    let _ = get_board(db, board_id).await?;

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

    let now = now_rfc3339();
    let board = board_id.to_string();
    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;

        let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM board_nodes WHERE board_id = ?")
            .bind(&board)
            .fetch_one(&mut *tx)
            .await?;
        let mut index = existing;

        for asset_id in asset_ids {
            // 素材已经不存在（彻底删除）就跳过，不要让整批失败。
            let kind: Option<String> = sqlx::query_scalar(
                "SELECT asset_kind FROM assets WHERE id = ? AND deleted_at IS NULL",
            )
            .bind(&asset_id)
            .fetch_optional(&mut *tx)
            .await?;
            let Some(kind) = kind else { continue };

            let node_type = if kind == "link" { "link" } else { "file" };
            let x = (index % 5) as f64 * 240.0;
            let y = (index / 5) as f64 * 200.0;
            let (w, h) = default_size(node_type);
            let node_id = Uuid::now_v7().to_string();

            let result = sqlx::query(
                "INSERT OR IGNORE INTO board_nodes
                 (id, board_id, type, asset_id, x, y, width, height, z,
                  created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&node_id)
            .bind(&board)
            .bind(node_type)
            .bind(&asset_id)
            .bind(x)
            .bind(y)
            .bind(w)
            .bind(h)
            .bind(index)
            .bind(&now)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() > 0 {
                index += 1;
            }
        }

        sqlx::query("UPDATE boards SET updated_at = ? WHERE id = ?")
            .bind(&now)
            .bind(&board)
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;
        Ok(())
    })
    .await?;

    get_board_detail(db, board_id).await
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

/// 建连线：两端必须都在画布上；重复连线幂等。
pub async fn create_edge(
    db: &Db,
    board_id: &str,
    request: CreateBoardEdgeRequest,
) -> Result<BoardEdgeDTO, ApiError> {
    let _ = get_board(db, board_id).await?;

    let source = request.source_node_id.trim().to_string();
    let target = request.target_node_id.trim().to_string();
    if source.is_empty() || target.is_empty() {
        return Err(ApiError::InvalidRequest("连线两端不能为空".to_string()));
    }
    if source == target {
        return Err(ApiError::InvalidRequest("不能连到自己".to_string()));
    }

    let from_side = validate_optional_enum(request.from_side.as_deref(), &BOARD_EDGE_SIDES, "from_side")?;
    let to_side = validate_optional_enum(request.to_side.as_deref(), &BOARD_EDGE_SIDES, "to_side")?;
    let from_end = validate_optional_enum(request.from_end.as_deref(), &BOARD_EDGE_ENDS, "from_end")?;
    let to_end = validate_optional_enum(request.to_end.as_deref(), &BOARD_EDGE_ENDS, "to_end")?;
    // 默认表现：右出左入、终点箭头，与旧版视觉一致。
    let from_side = from_side.or_else(|| Some("right".to_string()));
    let to_side = to_side.or_else(|| Some("left".to_string()));
    let from_end = from_end.or_else(|| Some("none".to_string()));
    let to_end = to_end.or_else(|| Some("arrow".to_string()));

    let id = Uuid::now_v7().to_string();
    let label = request.label;
    let color = request.color;
    let board = board_id.to_string();
    let now = now_rfc3339();
    let insert_id = id.clone();
    let write_source = source.clone();
    let write_target = target.clone();

    let ok = db
        .write(move |pool| async move {
            let mut tx = pool.begin().await?;
            let members: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM board_nodes WHERE board_id = ? AND id IN (?, ?)",
            )
            .bind(&board)
            .bind(&write_source)
            .bind(&write_target)
            .fetch_one(&mut *tx)
            .await?;
            if members < 2 {
                return Ok(false);
            }
            sqlx::query(
                "INSERT OR IGNORE INTO board_edges
                 (id, board_id, source_node_id, target_node_id,
                  from_side, to_side, from_end, to_end, label, color, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&insert_id)
            .bind(&board)
            .bind(&write_source)
            .bind(&write_target)
            .bind(&from_side)
            .bind(&to_side)
            .bind(&from_end)
            .bind(&to_end)
            .bind(&label)
            .bind(&color)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
            sqlx::query("UPDATE boards SET updated_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&board)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(true)
        })
        .await?;

    if !ok {
        return Err(ApiError::InvalidRequest("连线两端必须是画布上的节点".to_string()));
    }

    // 幂等命中已有连线时，返回库里那条真实记录，避免前端拿到一个不存在的 id。
    let row = sqlx::query_as::<_, BoardEdgeRow>(
        "SELECT id, source_node_id, target_node_id,
                from_side, to_side, from_end, to_end, label, color
         FROM board_edges
         WHERE board_id = ? AND source_node_id = ? AND target_node_id = ?",
    )
    .bind(board_id)
    .bind(&source)
    .bind(&target)
    .fetch_optional(db.pool())
    .await
    .map_err(anyhow::Error::from)?
    .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("连线写入后未能读回")))?;

    Ok(edge_dto(row))
}

/// 删连线：幂等。
pub async fn delete_edge(db: &Db, board_id: &str, edge_id: &str) -> Result<(), ApiError> {
    let _ = get_board(db, board_id).await?;

    let board = board_id.to_string();
    let edge = edge_id.to_string();
    let now = now_rfc3339();
    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM board_edges WHERE board_id = ? AND id = ?")
            .bind(&board)
            .bind(&edge)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE boards SET updated_at = ? WHERE id = ?")
            .bind(&now)
            .bind(&board)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    })
    .await?;
    Ok(())
}
