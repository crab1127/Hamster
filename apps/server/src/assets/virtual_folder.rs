//! 虚拟文件夹 CRUD 与成员映射。
//!
//! 树结构存 `virtual_folder_tree.content` 的扁平 `nodes[]`；
//! 素材归属仍在 `asset_folder_members`，供搜索 SQL 使用。

use std::collections::{HashMap, HashSet};

use hdm_api_contract::{
    CreateVirtualFolderRequest, MoveVirtualFolderRequest, PutVirtualFolderTreeRequest,
    UpdateVirtualFolderRequest, VirtualFolderDTO, VirtualFolderMembersRequest,
    VirtualFolderMembersResponse, VirtualFolderNodeDTO, VirtualFolderTreeDTO,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

/// 持久化节点（无 children；侧栏响应再组装成树）。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredFolderNode {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    name: String,
    /// 同级内顺序。旧文档没有这个字段时默认 0，全部相等 → 退回按名称排。
    #[serde(default)]
    sort_order: i64,
    created_at: String,
    updated_at: String,
}

/// 同级排序键：`sort_order` 优先，再按名称（大小写不敏感）、id 兜底保证稳定。
fn sibling_order(a: &StoredFolderNode, b: &StoredFolderNode) -> std::cmp::Ordering {
    a.sort_order
        .cmp(&b.sort_order)
        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        .then_with(|| a.id.cmp(&b.id))
}

/// 某父级下的直接子节点（已排好序）。
fn children_of(doc: &VirtualFolderTreeDoc, parent: Option<&str>) -> Vec<StoredFolderNode> {
    let mut nodes: Vec<StoredFolderNode> = doc
        .nodes
        .iter()
        .filter(|n| n.parent_id.as_deref() == parent)
        .cloned()
        .collect();
    nodes.sort_by(sibling_order);
    nodes
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct VirtualFolderTreeDoc {
    #[serde(default)]
    nodes: Vec<StoredFolderNode>,
}

fn normalize_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::InvalidRequest("文件夹名称不能为空".to_string()));
    }
    if name.len() > 120 {
        return Err(ApiError::InvalidRequest("文件夹名称过长".to_string()));
    }
    Ok(name)
}

fn parse_doc(raw: &str) -> Result<VirtualFolderTreeDoc, ApiError> {
    if raw.trim().is_empty() {
        return Ok(VirtualFolderTreeDoc::default());
    }
    serde_json::from_str(raw).map_err(|e| {
        ApiError::Internal(anyhow::anyhow!("虚拟文件夹树 JSON 损坏: {e}"))
    })
}

fn serialize_doc(doc: &VirtualFolderTreeDoc) -> Result<String, ApiError> {
    serde_json::to_string(doc).map_err(|e| {
        ApiError::Internal(anyhow::anyhow!("序列化虚拟文件夹树失败: {e}"))
    })
}

async fn load_doc(db: &Db) -> Result<(VirtualFolderTreeDoc, String), ApiError> {
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT content, updated_at FROM virtual_folder_tree WHERE id = 1")
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?;
    let Some((content, updated_at)) = row else {
        return Err(ApiError::Internal(anyhow::anyhow!(
            "virtual_folder_tree 单例行缺失"
        )));
    };
    Ok((parse_doc(&content)?, updated_at))
}

/// 每个虚拟夹的完整路径（从根到该夹的 name 段），供导出到本地目录时还原层级。
///
/// 未知 parent 视作根；`guard` 防环（正常数据由 move 的环检测保证，这里只做防御）。
pub(crate) async fn folder_paths(db: &Db) -> Result<HashMap<String, Vec<String>>, ApiError> {
    let (doc, _) = load_doc(db).await?;
    let by_id: HashMap<&str, &StoredFolderNode> =
        doc.nodes.iter().map(|node| (node.id.as_str(), node)).collect();
    let mut result = HashMap::with_capacity(doc.nodes.len());
    for node in &doc.nodes {
        let mut path = Vec::new();
        let mut cursor = Some(node);
        let mut guard = 0usize;
        while let Some(current) = cursor {
            path.push(current.name.clone());
            cursor = current
                .parent_id
                .as_deref()
                .and_then(|parent| by_id.get(parent).copied());
            guard += 1;
            if guard > 1024 {
                break;
            }
        }
        path.reverse();
        result.insert(node.id.clone(), path);
    }
    Ok(result)
}

/// 元数据导出用：每个虚拟夹的 `(id, parent_id, name, 夹内未删除素材数)`。
///
/// 只给清单，不返回树形结构——调用方（库备份）直接序列化，不需要 children。
pub(crate) async fn folder_catalog(
    db: &Db,
) -> Result<Vec<(String, Option<String>, String, i64)>, ApiError> {
    let (doc, _) = load_doc(db).await?;
    let counts = asset_counts(db).await.map_err(anyhow::Error::from)?;
    Ok(doc
        .nodes
        .iter()
        .map(|node| {
            (
                node.id.clone(),
                node.parent_id.clone(),
                node.name.clone(),
                counts.get(&node.id).copied().unwrap_or(0),
            )
        })
        .collect())
}

async fn save_doc(db: &Db, doc: &VirtualFolderTreeDoc, updated_at: &str) -> Result<(), ApiError> {
    let content = serialize_doc(doc)?;
    let bind_content = content.clone();
    let bind_updated = updated_at.to_string();
    db.write(move |pool| async move {
        let result = sqlx::query(
            "UPDATE virtual_folder_tree SET content = ?, updated_at = ? WHERE id = 1",
        )
        .bind(&bind_content)
        .bind(&bind_updated)
        .execute(&pool)
        .await?;
        if result.rows_affected() == 0 {
            anyhow::bail!("virtual_folder_tree 单例行缺失");
        }
        Ok(())
    })
    .await?;
    Ok(())
}

async fn asset_counts(db: &Db) -> anyhow::Result<HashMap<String, i64>> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT folder_id, COUNT(*) FROM asset_folder_members m
         JOIN assets a ON a.id = m.asset_id AND a.deleted_at IS NULL
         GROUP BY folder_id",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows.into_iter().collect())
}

fn find_node<'a>(doc: &'a VirtualFolderTreeDoc, id: &str) -> Option<&'a StoredFolderNode> {
    doc.nodes.iter().find(|n| n.id == id)
}

fn find_node_mut<'a>(
    doc: &'a mut VirtualFolderTreeDoc,
    id: &str,
) -> Option<&'a mut StoredFolderNode> {
    doc.nodes.iter_mut().find(|n| n.id == id)
}

fn ensure_folder_in_doc(doc: &VirtualFolderTreeDoc, id: &str) -> Result<(), ApiError> {
    if find_node(doc, id).is_none() {
        return Err(ApiError::InvalidRequest("虚拟文件夹不存在".to_string()));
    }
    Ok(())
}

fn sibling_name_taken(
    doc: &VirtualFolderTreeDoc,
    parent_id: Option<&str>,
    name: &str,
    exclude_id: Option<&str>,
) -> bool {
    doc.nodes.iter().any(|n| {
        n.parent_id.as_deref() == parent_id
            && n.name == name
            && exclude_id.is_none_or(|ex| n.id != ex)
    })
}

/// 防止把节点挂到自己的子孙下。
fn would_create_cycle(doc: &VirtualFolderTreeDoc, id: &str, new_parent: &str) -> Result<bool, ApiError> {
    if id == new_parent {
        return Ok(true);
    }
    let mut current = Some(new_parent.to_string());
    let mut guard = 0;
    while let Some(cursor) = current {
        guard += 1;
        if guard > 10_000 {
            return Err(ApiError::Internal(anyhow::anyhow!("虚拟文件夹树过深或成环")));
        }
        if cursor == id {
            return Ok(true);
        }
        current = find_node(doc, &cursor).and_then(|n| n.parent_id.clone());
    }
    Ok(false)
}

/// 收集某节点及其全部子孙 id（含自身）。
fn collect_subtree_ids(doc: &VirtualFolderTreeDoc, root_id: &str) -> HashSet<String> {
    let mut ids = HashSet::new();
    ids.insert(root_id.to_string());
    let mut changed = true;
    while changed {
        changed = false;
        for n in &doc.nodes {
            if let Some(parent) = n.parent_id.as_deref() {
                if ids.contains(parent) && ids.insert(n.id.clone()) {
                    changed = true;
                }
            }
        }
    }
    ids
}

fn build_api_tree(
    doc: &VirtualFolderTreeDoc,
    counts: &HashMap<String, i64>,
) -> Vec<VirtualFolderNodeDTO> {
    let mut by_parent: HashMap<Option<String>, Vec<VirtualFolderNodeDTO>> = HashMap::new();
    for n in doc.nodes.clone() {
        let asset_count = counts.get(&n.id).copied().unwrap_or(0);
        by_parent
            .entry(n.parent_id.clone())
            .or_default()
            .push(VirtualFolderNodeDTO {
                id: n.id,
                parent_id: n.parent_id,
                name: n.name,
                sort_order: n.sort_order,
                created_at: n.created_at,
                updated_at: n.updated_at,
                asset_count,
                children: Vec::new(),
            });
    }
    // 同级按手动顺序排；`sort_order` 相同（旧数据全是 0）时按名称，行为和迭代 12 一致。
    for nodes in by_parent.values_mut() {
        nodes.sort_by(|a, b| {
            a.sort_order
                .cmp(&b.sort_order)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    fn attach(
        parent: Option<String>,
        by_parent: &mut HashMap<Option<String>, Vec<VirtualFolderNodeDTO>>,
    ) -> Vec<VirtualFolderNodeDTO> {
        let mut nodes = by_parent.remove(&parent).unwrap_or_default();
        for node in &mut nodes {
            node.children = attach(Some(node.id.clone()), by_parent);
        }
        nodes
    }

    attach(None, &mut by_parent)
}

pub async fn list_tree(db: &Db) -> Result<VirtualFolderTreeDTO, ApiError> {
    let (doc, updated_at) = load_doc(db).await?;
    let counts = asset_counts(db).await?;
    Ok(VirtualFolderTreeDTO {
        updated_at,
        tree: build_api_tree(&doc, &counts),
    })
}

/// 把嵌套树压成扁平 nodes；同级顺序按 children 数组下标重编。
fn flatten_incoming_tree(
    tree: &[VirtualFolderNodeDTO],
    parent_id: Option<String>,
    existing: &HashMap<String, &StoredFolderNode>,
    now: &str,
    out: &mut Vec<StoredFolderNode>,
    seen: &mut HashSet<String>,
) -> Result<(), ApiError> {
    let mut sibling_names = HashSet::new();
    for (index, node) in tree.iter().enumerate() {
        let name = normalize_name(&node.name)?;
        if !sibling_names.insert(name.clone()) {
            return Err(ApiError::InvalidRequest("同级已有同名文件夹".to_string()));
        }
        let id = node.id.trim();
        if id.is_empty() {
            return Err(ApiError::InvalidRequest("文件夹 id 不能为空".to_string()));
        }
        if !seen.insert(id.to_string()) {
            return Err(ApiError::InvalidRequest(format!("重复的文件夹 id：{id}")));
        }
        if let Some(parent) = parent_id.as_deref() {
            if parent == id {
                return Err(ApiError::InvalidRequest(
                    "不能把文件夹挂到自己下面".to_string(),
                ));
            }
        }

        let (created_at, updated_at) = match existing.get(id) {
            Some(prev) if prev.name == name && prev.parent_id == parent_id => {
                (prev.created_at.clone(), prev.updated_at.clone())
            }
            Some(prev) => (prev.created_at.clone(), now.to_string()),
            None => (now.to_string(), now.to_string()),
        };

        out.push(StoredFolderNode {
            id: id.to_string(),
            parent_id: parent_id.clone(),
            name,
            sort_order: index as i64,
            created_at,
            updated_at,
        });

        flatten_incoming_tree(
            &node.children,
            Some(id.to_string()),
            existing,
            now,
            out,
            seen,
        )?;
    }
    Ok(())
}

/// 整树替换：`updated_at` 乐观锁；被删夹的成员映射一并清掉。
pub async fn put_tree(
    db: &Db,
    request: PutVirtualFolderTreeRequest,
) -> Result<VirtualFolderTreeDTO, ApiError> {
    let (doc, current_updated_at) = load_doc(db).await?;
    if request.updated_at.trim() != current_updated_at {
        return Err(ApiError::Conflict(
            "虚拟文件夹树已被其它操作更新，请刷新后重试".to_string(),
        ));
    }

    let existing: HashMap<String, &StoredFolderNode> =
        doc.nodes.iter().map(|n| (n.id.clone(), n)).collect();
    let old_ids: HashSet<String> = existing.keys().cloned().collect();

    let now = now_rfc3339();
    let mut nodes = Vec::new();
    let mut seen = HashSet::new();
    flatten_incoming_tree(
        &request.tree,
        None,
        &existing,
        &now,
        &mut nodes,
        &mut seen,
    )?;

    // 防御：扁平结果里 parent 必须存在（根除外）。
    for node in &nodes {
        if let Some(parent) = node.parent_id.as_deref() {
            if !seen.contains(parent) {
                return Err(ApiError::InvalidRequest(format!(
                    "父文件夹不存在：{parent}"
                )));
            }
        }
    }

    let removed: Vec<String> = old_ids.difference(&seen).cloned().collect();
    let next_doc = VirtualFolderTreeDoc { nodes };
    let content = serialize_doc(&next_doc)?;
    let bind_now = now.clone();
    let folder_ids = removed.clone();

    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;
        sqlx::query("UPDATE virtual_folder_tree SET content = ?, updated_at = ? WHERE id = 1")
            .bind(&content)
            .bind(&bind_now)
            .execute(&mut *tx)
            .await?;

        if !folder_ids.is_empty() {
            let mut qb =
                sqlx::QueryBuilder::new("DELETE FROM asset_folder_members WHERE folder_id IN (");
            let mut separated = qb.separated(", ");
            for fid in &folder_ids {
                separated.push_bind(fid.clone());
            }
            separated.push_unseparated(")");
            qb.build().execute(&mut *tx).await?;
        }

        tx.commit().await?;
        Ok(())
    })
    .await?;

    let counts = asset_counts(db).await?;
    Ok(VirtualFolderTreeDTO {
        updated_at: now,
        tree: build_api_tree(&next_doc, &counts),
    })
}

pub async fn create_folder(
    db: &Db,
    request: CreateVirtualFolderRequest,
) -> Result<VirtualFolderDTO, ApiError> {
    let name = normalize_name(&request.name)?;
    let (mut doc, _) = load_doc(db).await?;
    if let Some(parent_id) = request.parent_id.as_deref() {
        ensure_folder_in_doc(&doc, parent_id)?;
    }
    if sibling_name_taken(&doc, request.parent_id.as_deref(), &name, None) {
        return Err(ApiError::InvalidRequest("同级已有同名文件夹".to_string()));
    }

    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let parent_id = request.parent_id.clone();
    // 新节点排在同级末尾：追加到列表底部才符合“刚建出来的就在最后”的预期。
    let sort_order = children_of(&doc, parent_id.as_deref())
        .last()
        .map(|node| node.sort_order + 1)
        .unwrap_or(0);
    doc.nodes.push(StoredFolderNode {
        id: id.clone(),
        parent_id: parent_id.clone(),
        name: name.clone(),
        sort_order,
        created_at: now.clone(),
        updated_at: now.clone(),
    });
    save_doc(db, &doc, &now).await?;

    Ok(VirtualFolderDTO {
        id,
        parent_id,
        name,
        sort_order,
        created_at: now.clone(),
        updated_at: now,
        asset_count: 0,
    })
}

pub async fn update_folder(
    db: &Db,
    id: &str,
    request: UpdateVirtualFolderRequest,
) -> Result<VirtualFolderDTO, ApiError> {
    let (mut doc, _) = load_doc(db).await?;
    let Some(existing) = find_node(&doc, id).cloned() else {
        return Err(ApiError::InvalidRequest("虚拟文件夹不存在".to_string()));
    };

    let mut parent_id = existing.parent_id.clone();
    let mut name = existing.name.clone();

    if let Some(next_name) = request.name.as_deref() {
        name = normalize_name(next_name)?;
    }

    if let Some(next_parent) = request.parent_id {
        if let Some(ref parent) = next_parent {
            ensure_folder_in_doc(&doc, parent)?;
            if would_create_cycle(&doc, id, parent)? {
                return Err(ApiError::InvalidRequest(
                    "不能把文件夹移动到自己的子文件夹下".to_string(),
                ));
            }
        }
        parent_id = next_parent;
    }

    if sibling_name_taken(&doc, parent_id.as_deref(), &name, Some(id)) {
        return Err(ApiError::InvalidRequest("同级已有同名文件夹".to_string()));
    }

    let now = now_rfc3339();
    let node = find_node_mut(&mut doc, id).expect("上面已确认存在");
    node.parent_id = parent_id.clone();
    node.name = name.clone();
    // 改名 / 换父级不改顺序；但换了父级且旧序号被新兄弟占着也没关系——
    // 同级比较是 (sort_order, name)，同名会被重名校验先挡掉。
    node.updated_at = now.clone();
    let created_at = node.created_at.clone();
    let sort_order = node.sort_order;
    save_doc(db, &doc, &now).await?;

    let counts = asset_counts(db).await?;
    Ok(VirtualFolderDTO {
        id: id.to_string(),
        parent_id,
        name,
        sort_order,
        created_at,
        updated_at: now,
        asset_count: counts.get(id).copied().unwrap_or(0),
    })
}

/// 移动 / 排序：换父级、指定落点序号，并把目标父级下的兄弟重排成 `0..n`。
///
/// 语义与文件管理器的拖拽一致：`index` 是**插入后**在目标父级里的位置，
/// 越界会被夹到两端；不传则放到末尾。环检测与重名校验和 `update_folder` 一致。
pub async fn move_folder(
    db: &Db,
    id: &str,
    request: MoveVirtualFolderRequest,
) -> Result<VirtualFolderDTO, ApiError> {
    let (mut doc, _) = load_doc(db).await?;
    let Some(existing) = find_node(&doc, id).cloned() else {
        return Err(ApiError::InvalidRequest("虚拟文件夹不存在".to_string()));
    };

    let parent_id = match request.parent_id {
        Some(next_parent) => {
            if let Some(ref parent) = next_parent {
                ensure_folder_in_doc(&doc, parent)?;
                if would_create_cycle(&doc, id, parent)? {
                    return Err(ApiError::InvalidRequest(
                        "不能把文件夹移动到自己的子文件夹下".to_string(),
                    ));
                }
            }
            next_parent
        }
        None => existing.parent_id.clone(),
    };

    if sibling_name_taken(&doc, parent_id.as_deref(), &existing.name, Some(id)) {
        return Err(ApiError::InvalidRequest("同级已有同名文件夹".to_string()));
    }

    // 目标父级的兄弟（已排序，且不含自己）——重排就是在这串里插入再重新编号。
    let mut siblings: Vec<String> = children_of(&doc, parent_id.as_deref())
        .into_iter()
        .filter(|node| node.id != id)
        .map(|node| node.id)
        .collect();
    let index = request.index.unwrap_or(siblings.len() as i64);
    let index = index.clamp(0, siblings.len() as i64) as usize;
    siblings.insert(index, id.to_string());

    let now = now_rfc3339();
    let mut updated_sort_order = 0;
    for (order, sibling_id) in siblings.iter().enumerate() {
        if let Some(node) = find_node_mut(&mut doc, sibling_id) {
            node.sort_order = order as i64;
            if sibling_id == id {
                node.parent_id = parent_id.clone();
                node.updated_at = now.clone();
                updated_sort_order = order as i64;
            }
        }
    }

    // 旧父级也要重排，否则会留下空洞（`0,2,3`）。排序本身不受影响，
    // 但「同级序号 = 0..n-1」这个不变量值得一直成立，后续 ±1 才好推理。
    if existing.parent_id != parent_id {
        let orphans: Vec<String> = children_of(&doc, existing.parent_id.as_deref())
            .into_iter()
            .filter(|node| node.id != id)
            .map(|node| node.id)
            .collect();
        for (order, sibling_id) in orphans.iter().enumerate() {
            if let Some(node) = find_node_mut(&mut doc, sibling_id) {
                node.sort_order = order as i64;
            }
        }
    }
    save_doc(db, &doc, &now).await?;

    let counts = asset_counts(db).await?;
    Ok(VirtualFolderDTO {
        id: id.to_string(),
        parent_id,
        name: existing.name,
        sort_order: updated_sort_order,
        created_at: existing.created_at,
        updated_at: now,
        asset_count: counts.get(id).copied().unwrap_or(0),
    })
}

pub async fn delete_folder(db: &Db, id: &str) -> Result<(), ApiError> {
    let (mut doc, _) = load_doc(db).await?;
    ensure_folder_in_doc(&doc, id)?;

    let remove_ids = collect_subtree_ids(&doc, id);
    doc.nodes.retain(|n| !remove_ids.contains(&n.id));
    let now = now_rfc3339();
    let content = serialize_doc(&doc)?;
    let folder_ids: Vec<String> = remove_ids.into_iter().collect();

    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;
        sqlx::query("UPDATE virtual_folder_tree SET content = ?, updated_at = ? WHERE id = 1")
            .bind(&content)
            .bind(&now)
            .execute(&mut *tx)
            .await?;

        if !folder_ids.is_empty() {
            let mut qb =
                sqlx::QueryBuilder::new("DELETE FROM asset_folder_members WHERE folder_id IN (");
            let mut separated = qb.separated(", ");
            for fid in &folder_ids {
                separated.push_bind(fid.clone());
            }
            separated.push_unseparated(")");
            qb.build().execute(&mut *tx).await?;
        }

        tx.commit().await?;
        Ok(())
    })
    .await?;
    Ok(())
}

pub async fn add_members(
    db: &Db,
    folder_id: &str,
    request: VirtualFolderMembersRequest,
) -> Result<VirtualFolderMembersResponse, ApiError> {
    let (doc, _) = load_doc(db).await?;
    ensure_folder_in_doc(&doc, folder_id)?;
    let mut ids: Vec<String> = request
        .asset_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if ids.is_empty() {
        return Ok(VirtualFolderMembersResponse {
            affected: 0,
            skipped: 0,
        });
    }
    if ids.len() > 500 {
        return Err(ApiError::InvalidRequest("单次最多 500 个素材".to_string()));
    }

    let mut existing = HashSet::new();
    {
        let mut qb = sqlx::QueryBuilder::new(
            "SELECT id FROM assets WHERE deleted_at IS NULL AND id IN (",
        );
        let mut separated = qb.separated(", ");
        for id in &ids {
            separated.push_bind(id.clone());
        }
        separated.push_unseparated(")");
        let rows: Vec<(String,)> = qb
            .build_query_as()
            .fetch_all(db.pool())
            .await
            .map_err(anyhow::Error::from)?;
        existing.extend(rows.into_iter().map(|(id,)| id));
    }

    let skipped = (ids.len() - existing.len()) as i64;
    ids.retain(|id| existing.contains(id));

    let folder_id = folder_id.to_string();
    let affected = db
        .write(move |pool| async move {
            let mut affected = 0_i64;
            for asset_id in ids {
                let result = sqlx::query(
                    "INSERT OR IGNORE INTO asset_folder_members (asset_id, folder_id) VALUES (?, ?)",
                )
                .bind(&asset_id)
                .bind(&folder_id)
                .execute(&pool)
                .await?;
                affected += result.rows_affected() as i64;
            }
            Ok(affected)
        })
        .await?;

    Ok(VirtualFolderMembersResponse { affected, skipped })
}

pub async fn remove_members(
    db: &Db,
    folder_id: &str,
    request: VirtualFolderMembersRequest,
) -> Result<VirtualFolderMembersResponse, ApiError> {
    let (doc, _) = load_doc(db).await?;
    ensure_folder_in_doc(&doc, folder_id)?;
    let ids: Vec<String> = request
        .asset_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if ids.is_empty() {
        return Ok(VirtualFolderMembersResponse {
            affected: 0,
            skipped: 0,
        });
    }

    let folder_id = folder_id.to_string();
    let affected = db
        .write(move |pool| async move {
            let mut qb = sqlx::QueryBuilder::new(
                "DELETE FROM asset_folder_members WHERE folder_id = ",
            );
            qb.push_bind(&folder_id);
            qb.push(" AND asset_id IN (");
            let mut separated = qb.separated(", ");
            for id in &ids {
                separated.push_bind(id.clone());
            }
            separated.push_unseparated(")");
            let result = qb.build().execute(&pool).await?;
            Ok(result.rows_affected() as i64)
        })
        .await?;

    Ok(VirtualFolderMembersResponse {
        affected,
        skipped: 0,
    })
}

/// 「复制进库 + 镜像源目录层级」的构建器（迭代 51）。
///
/// 虚拟夹树是单行 JSON，逐个 `save_doc` 的写放大是「文件数 × 整棵树」，
/// 上千个文件不可接受。所以扫描期间只在内存里攒，结束时一次事务落库。
///
/// 提交时**重新读一次最新文档**再合并：扫描可能跑几分钟，期间用户手动
/// 改名 / 新建 / 删除的夹必须保留，不能被开始时的快照覆盖。
pub(crate) struct MirrorBuilder {
    /// 扫描开始时的快照，只用于「同级是否已有同名夹」与「算末尾 sort_order」。
    base: VirtualFolderTreeDoc,
    /// 本次新建、尚未落库的节点。
    pending: Vec<StoredFolderNode>,
    /// `(父级, 名称)` → 夹 id，避免每个文件都线性扫一遍。
    index: HashMap<(Option<String>, String), String>,
    /// 父级 → 下一个可用 `sort_order`。
    next_order: HashMap<Option<String>, i64>,
    /// 夹 id → 待挂载的素材 id。
    members: HashMap<String, Vec<String>>,
    now: String,
}

impl MirrorBuilder {
    pub(crate) async fn new(db: &Db) -> Result<Self, ApiError> {
        let (base, _) = load_doc(db).await?;
        let mut builder = Self {
            base,
            pending: Vec::new(),
            index: HashMap::new(),
            next_order: HashMap::new(),
            members: HashMap::new(),
            now: now_rfc3339(),
        };
        builder.prime_index();
        Ok(builder)
    }

    /// 把快照里的 `(父级, 名称)` 灌进索引：已有同名夹直接复用，不另造一个。
    fn prime_index(&mut self) {
        for node in &self.base.nodes {
            self.index
                .entry((node.parent_id.clone(), node.name.clone()))
                .or_insert_with(|| node.id.clone());
        }
    }

    fn next_sort_order(&mut self, parent: Option<&str>) -> i64 {
        let key = parent.map(str::to_string);
        if let Some(next) = self.next_order.get(&key) {
            return *next;
        }
        let last = self
            .base
            .nodes
            .iter()
            .chain(self.pending.iter())
            .filter(|node| node.parent_id == key)
            .map(|node| node.sort_order)
            .max();
        let next = last.map(|value| value + 1).unwrap_or(0);
        self.next_order.insert(key, next);
        next
    }

    /// 逐级确保 `顶层夹 / 相对目录…` 存在，返回文件直接所属的那一层夹 id。
    pub(crate) fn ensure_dir(&mut self, top: &str, rel_parts: &[String]) -> String {
        let mut parent = self.ensure_child(None, top);
        for part in rel_parts {
            parent = self.ensure_child(Some(parent.clone()), part);
        }
        parent
    }

    fn ensure_child(&mut self, parent: Option<String>, raw_name: &str) -> String {
        let name = raw_name.trim();
        let key = (parent.clone(), name.to_string());
        if let Some(id) = self.index.get(&key) {
            return id.clone();
        }
        let id = Uuid::now_v7().to_string();
        let sort_order = self.next_sort_order(parent.as_deref());
        self.next_order.insert(parent.clone(), sort_order + 1);
        self.pending.push(StoredFolderNode {
            id: id.clone(),
            parent_id: parent.clone(),
            name: name.to_string(),
            sort_order,
            created_at: self.now.clone(),
            updated_at: self.now.clone(),
        });
        self.index.insert(key, id.clone());
        id
    }

    pub(crate) fn attach(&mut self, folder_id: String, asset_id: String) {
        self.members.entry(folder_id).or_default().push(asset_id);
    }

    /// 同一父级下本次新建的夹按名称重排。
    ///
    /// 不排的话顺序完全取决于文件系统的遍历顺序（NTFS 目录项顺序），
    /// 同一个源目录在两台机器上复制出来可能是两种排法。已有夹的位置不动，
    /// 新建的排在它们之后，只重编自己这一批的序号。
    fn resequence_pending(&mut self) {
        let mut base_max: HashMap<Option<String>, i64> = HashMap::new();
        for node in &self.base.nodes {
            let entry = base_max.entry(node.parent_id.clone()).or_insert(-1);
            if node.sort_order > *entry {
                *entry = node.sort_order;
            }
        }

        let mut groups: HashMap<Option<String>, Vec<usize>> = HashMap::new();
        for (index, node) in self.pending.iter().enumerate() {
            groups.entry(node.parent_id.clone()).or_default().push(index);
        }

        for (parent, mut indexes) in groups {
            indexes.sort_by(|a, b| {
                self.pending[*a]
                    .name
                    .to_lowercase()
                    .cmp(&self.pending[*b].name.to_lowercase())
            });
            let start = base_max.get(&parent).copied().unwrap_or(-1) + 1;
            for (offset, index) in indexes.into_iter().enumerate() {
                self.pending[index].sort_order = start + offset as i64;
            }
        }
    }

    /// 一次事务写回：树 JSON + 成员映射。返回本次**新建**的夹数。
    pub(crate) async fn commit(mut self, db: &Db) -> Result<u64, ApiError> {
        self.resequence_pending();
        let (mut doc, _) = load_doc(db).await?;
        let mut created = 0_u64;
        let mut known: HashSet<String> = doc.nodes.iter().map(|node| node.id.clone()).collect();

        for mut node in self.pending {
            if !known.insert(node.id.clone()) {
                continue;
            }
            // 父级在扫描期间被删了：提升到根级，而不是造一个挂不上树的孤儿节点。
            if let Some(parent) = node.parent_id.clone() {
                if !known.contains(&parent) {
                    node.parent_id = None;
                }
            }
            doc.nodes.push(node);
            created += 1;
        }

        let members: Vec<(String, Vec<String>)> = self
            .members
            .into_iter()
            .filter(|(folder_id, _)| known.contains(folder_id))
            .collect();
        if created == 0 && members.is_empty() {
            return Ok(0);
        }

        let content = serialize_doc(&doc)?;
        let now = now_rfc3339();
        db.write(move |pool| async move {
            let mut tx = pool.begin().await?;
            sqlx::query("UPDATE virtual_folder_tree SET content = ?, updated_at = ? WHERE id = 1")
                .bind(&content)
                .bind(&now)
                .execute(&mut *tx)
                .await?;

            for (folder_id, ids) in &members {
                // 单次最多 500 个素材，与 `add_members` 的批上限一致。
                for chunk in ids.chunks(500) {
                    let mut qb = sqlx::QueryBuilder::new(
                        "INSERT OR IGNORE INTO asset_folder_members (asset_id, folder_id) ",
                    );
                    qb.push_values(chunk, |mut row, asset_id| {
                        row.push_bind(asset_id).push_bind(folder_id);
                    });
                    qb.build().execute(&mut *tx).await?;
                }
            }

            tx.commit().await?;
            Ok(())
        })
        .await?;
        Ok(created)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn fixture() -> (Db, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("vf.db")).await.unwrap();
        (db, dir)
    }

    async fn insert_asset(db: &Db, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, ?, ?, 'png', 1, 0, ?, ?)",
        )
        .bind(&id)
        .bind(format!("C:/media/{name}"))
        .bind(name)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn tree_members_and_delete_cascade() {
        let (db, _dir) = fixture().await;
        let root = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "项目A".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        let child = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "参考".into(),
                parent_id: Some(root.id.clone()),
            },
        )
        .await
        .unwrap();

        let asset = insert_asset(&db, "a.png").await;
        let added = add_members(
            &db,
            &child.id,
            VirtualFolderMembersRequest {
                asset_ids: vec![asset.clone(), "missing".into()],
            },
        )
        .await
        .unwrap();
        assert_eq!(added.affected, 1);
        assert_eq!(added.skipped, 1);

        let tree = list_tree(&db).await.unwrap().tree;
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].children.len(), 1);
        assert_eq!(tree[0].children[0].asset_count, 1);

        delete_folder(&db, &root.id).await.unwrap();
        assert!(list_tree(&db).await.unwrap().tree.is_empty());
        let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_folder_members")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(members, 0);
    }

    #[tokio::test]
    async fn move_reorders_siblings_and_requires_intact_index() {
        let (db, _dir) = fixture().await;
        let mut ids = Vec::new();
        for name in ["a", "b", "c"] {
            ids.push(
                create_folder(
                    &db,
                    CreateVirtualFolderRequest {
                        name: name.into(),
                        parent_id: None,
                    },
                )
                .await
                .unwrap()
                .id,
            );
        }

        // 新建即追加：同级顺序 = 创建顺序，而不是字母序（c 排在最后）。
        let names = |tree: Vec<VirtualFolderNodeDTO>| -> Vec<String> {
            tree.into_iter().map(|node| node.name).collect()
        };
        assert_eq!(names(list_tree(&db).await.unwrap().tree), vec!["a", "b", "c"]);

        // 把 c 拖到最前。
        move_folder(
            &db,
            &ids[2],
            MoveVirtualFolderRequest {
                parent_id: None,
                index: Some(0),
            },
        )
        .await
        .unwrap();
        let tree = list_tree(&db).await.unwrap().tree;
        assert_eq!(names(tree.clone()), vec!["c", "a", "b"]);
        // 序号必须连续，前端才能用 ±1 做上移 / 下移。
        let orders: Vec<i64> = tree.iter().map(|node| node.sort_order).collect();
        assert_eq!(orders, vec![0, 1, 2]);

        // index 越界夹到末尾，不报错。
        move_folder(
            &db,
            &ids[0],
            MoveVirtualFolderRequest {
                parent_id: None,
                index: Some(99),
            },
        )
        .await
        .unwrap();
        assert_eq!(
            names(list_tree(&db).await.unwrap().tree),
            vec!["c", "b", "a"],
            "越界索引应夹到末尾"
        );
    }

    #[tokio::test]
    async fn move_into_parent_appends_at_end() {
        let (db, _dir) = fixture().await;
        let parent = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "父".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        let child = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "子".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        let sibling = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "兄弟".into(),
                parent_id: Some(parent.id.clone()),
            },
        )
        .await
        .unwrap();

        // 不传 index = 追加到新父级末尾。
        move_folder(
            &db,
            &child.id,
            MoveVirtualFolderRequest {
                parent_id: Some(Some(parent.id.clone())),
                index: None,
            },
        )
        .await
        .unwrap();

        let tree = list_tree(&db).await.unwrap().tree;
        assert_eq!(tree.len(), 1);
        let children = &tree[0].children;
        assert_eq!(children.len(), 2);
        assert_eq!(children[1].id, child.id, "应排在已有兄弟之后");
        assert_eq!(children[0].id, sibling.id);
    }

    #[tokio::test]
    async fn rejects_cycle_move() {
        let (db, _dir) = fixture().await;
        let a = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "A".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        let b = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "B".into(),
                parent_id: Some(a.id.clone()),
            },
        )
        .await
        .unwrap();
        let err = update_folder(
            &db,
            &a.id,
            UpdateVirtualFolderRequest {
                name: None,
                parent_id: Some(Some(b.id)),
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, ApiError::InvalidRequest(_)));
    }

    #[tokio::test]
    async fn flat_nodes_roundtrip_in_db() {
        let (db, _dir) = fixture().await;
        let root = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "根".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "子".into(),
                parent_id: Some(root.id.clone()),
            },
        )
        .await
        .unwrap();

        let content: String =
            sqlx::query_scalar("SELECT content FROM virtual_folder_tree WHERE id = 1")
                .fetch_one(db.pool())
                .await
                .unwrap();
        let doc: VirtualFolderTreeDoc = serde_json::from_str(&content).unwrap();
        assert_eq!(doc.nodes.len(), 2);
        assert!(doc.nodes.iter().any(|n| n.parent_id.is_none()));
        assert!(doc.nodes.iter().any(|n| n.parent_id.as_deref() == Some(root.id.as_str())));
    }

    /// 镜像：已有同名夹复用，不另造一个；不足的层级补齐并挂上成员。
    #[tokio::test]
    async fn mirror_reuses_same_name_folder_and_builds_hierarchy() {
        let (db, _dir) = fixture().await;
        let existing = create_folder(
            &db,
            CreateVirtualFolderRequest {
                name: "照片".into(),
                parent_id: None,
            },
        )
        .await
        .unwrap();
        let asset = insert_asset(&db, "a.png").await;

        let mut builder = MirrorBuilder::new(&db).await.unwrap();
        let leaf = builder.ensure_dir("照片", &["2024".to_string(), "春".to_string()]);
        builder.attach(leaf, asset);
        let created = builder.commit(&db).await.unwrap();

        assert_eq!(created, 2, "只有「2024」「春」是新建的，「照片」复用已有夹");

        let tree = list_tree(&db).await.unwrap().tree;
        assert_eq!(tree.len(), 1, "不应该出现两个同名顶层夹");
        assert_eq!(tree[0].id, existing.id);
        assert_eq!(tree[0].children[0].name, "2024");
        assert_eq!(tree[0].children[0].children[0].name, "春");
        assert_eq!(tree[0].children[0].children[0].asset_count, 1);
    }

    /// 镜像：同一父级下的新建夹按名称排，不跟随文件系统遍历顺序。
    #[tokio::test]
    async fn mirror_orders_new_siblings_by_name() {
        let (db, _dir) = fixture().await;

        let mut builder = MirrorBuilder::new(&db).await.unwrap();
        // 故意先 b 后 a：真实遍历顺序由 NTFS 目录项决定，不会按名字来。
        builder.ensure_dir("相册", &["b".to_string()]);
        builder.ensure_dir("相册", &["a".to_string()]);
        builder.commit(&db).await.unwrap();

        let tree = list_tree(&db).await.unwrap().tree;
        let names: Vec<&str> = tree[0]
            .children
            .iter()
            .map(|node| node.name.as_str())
            .collect();
        assert_eq!(names, vec!["a", "b"]);
    }

    /// 镜像：重复导入同一目录（全命中去重）不该再建夹。
    #[tokio::test]
    async fn mirror_does_not_duplicate_when_nothing_inserted() {
        let (db, _dir) = fixture().await;

        let mut first = MirrorBuilder::new(&db).await.unwrap();
        let leaf = first.ensure_dir("导入", &[]);
        first.attach(leaf, insert_asset(&db, "x.png").await);
        assert_eq!(first.commit(&db).await.unwrap(), 1);

        // 第二轮没有新素材入库，调用方根本不会 attach，等价于空构建器。
        let second = MirrorBuilder::new(&db).await.unwrap();
        assert_eq!(second.commit(&db).await.unwrap(), 0);

        let tree = list_tree(&db).await.unwrap().tree;
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].name, "导入");
    }
}
