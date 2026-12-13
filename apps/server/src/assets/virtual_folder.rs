//! 虚拟文件夹 CRUD 与成员映射。
//!
//! 树结构存 `virtual_folder_tree.content` 的扁平 `nodes[]`；
//! 素材归属仍在 `asset_folder_members`，供搜索 SQL 使用。

use std::collections::{HashMap, HashSet};

use hdm_api_contract::{
    CreateVirtualFolderRequest, UpdateVirtualFolderRequest, VirtualFolderDTO,
    VirtualFolderMembersRequest, VirtualFolderMembersResponse, VirtualFolderNodeDTO,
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
    created_at: String,
    updated_at: String,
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
    let mut nodes: Vec<StoredFolderNode> = doc.nodes.clone();
    nodes.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });

    for n in nodes {
        let asset_count = counts.get(&n.id).copied().unwrap_or(0);
        by_parent
            .entry(n.parent_id.clone())
            .or_default()
            .push(VirtualFolderNodeDTO {
                id: n.id,
                parent_id: n.parent_id,
                name: n.name,
                created_at: n.created_at,
                updated_at: n.updated_at,
                asset_count,
                children: Vec::new(),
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

pub async fn list_tree(db: &Db) -> Result<Vec<VirtualFolderNodeDTO>, ApiError> {
    let (doc, _) = load_doc(db).await?;
    let counts = asset_counts(db).await?;
    Ok(build_api_tree(&doc, &counts))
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
    doc.nodes.push(StoredFolderNode {
        id: id.clone(),
        parent_id: parent_id.clone(),
        name: name.clone(),
        created_at: now.clone(),
        updated_at: now.clone(),
    });
    save_doc(db, &doc, &now).await?;

    Ok(VirtualFolderDTO {
        id,
        parent_id,
        name,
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
    node.updated_at = now.clone();
    let created_at = node.created_at.clone();
    save_doc(db, &doc, &now).await?;

    let counts = asset_counts(db).await?;
    Ok(VirtualFolderDTO {
        id: id.to_string(),
        parent_id,
        name,
        created_at,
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

        let tree = list_tree(&db).await.unwrap();
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].children.len(), 1);
        assert_eq!(tree[0].children[0].asset_count, 1);

        delete_folder(&db, &root.id).await.unwrap();
        assert!(list_tree(&db).await.unwrap().is_empty());
        let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_folder_members")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(members, 0);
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
}
