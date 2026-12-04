//! 虚拟文件夹 CRUD 与成员映射（迭代 12）。

use std::collections::{HashMap, HashSet};

use hdm_api_contract::{
    CreateVirtualFolderRequest, UpdateVirtualFolderRequest, VirtualFolderDTO,
    VirtualFolderMembersRequest, VirtualFolderMembersResponse, VirtualFolderNodeDTO,
};
use uuid::Uuid;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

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

async fn ensure_folder_exists(db: &Db, id: &str) -> Result<(), ApiError> {
    let found: Option<(String,)> = sqlx::query_as("SELECT id FROM virtual_folders WHERE id = ?")
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    if found.is_none() {
        return Err(ApiError::InvalidRequest("虚拟文件夹不存在".to_string()));
    }
    Ok(())
}

async fn sibling_name_taken(
    db: &Db,
    parent_id: Option<&str>,
    name: &str,
    exclude_id: Option<&str>,
) -> Result<bool, ApiError> {
    let row: Option<(String,)> = match (parent_id, exclude_id) {
        (Some(parent), Some(exclude)) => {
            sqlx::query_as(
                "SELECT id FROM virtual_folders WHERE parent_id = ? AND name = ? AND id <> ? LIMIT 1",
            )
            .bind(parent)
            .bind(name)
            .bind(exclude)
            .fetch_optional(db.pool())
            .await
        }
        (Some(parent), None) => {
            sqlx::query_as(
                "SELECT id FROM virtual_folders WHERE parent_id = ? AND name = ? LIMIT 1",
            )
            .bind(parent)
            .bind(name)
            .fetch_optional(db.pool())
            .await
        }
        (None, Some(exclude)) => {
            sqlx::query_as(
                "SELECT id FROM virtual_folders WHERE parent_id IS NULL AND name = ? AND id <> ? LIMIT 1",
            )
            .bind(name)
            .bind(exclude)
            .fetch_optional(db.pool())
            .await
        }
        (None, None) => {
            sqlx::query_as(
                "SELECT id FROM virtual_folders WHERE parent_id IS NULL AND name = ? LIMIT 1",
            )
            .bind(name)
            .fetch_optional(db.pool())
            .await
        }
    }
    .map_err(anyhow::Error::from)?;
    Ok(row.is_some())
}

/// 防止把节点挂到自己的子孙下。
async fn would_create_cycle(db: &Db, id: &str, new_parent: &str) -> Result<bool, ApiError> {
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
        let parent: Option<(Option<String>,)> =
            sqlx::query_as("SELECT parent_id FROM virtual_folders WHERE id = ?")
                .bind(&cursor)
                .fetch_optional(db.pool())
                .await
                .map_err(anyhow::Error::from)?;
        current = parent.and_then(|(p,)| p);
    }
    Ok(false)
}

pub async fn list_tree(db: &Db) -> Result<Vec<VirtualFolderNodeDTO>, ApiError> {
    let rows: Vec<(String, Option<String>, String, String, String)> = sqlx::query_as(
        "SELECT id, parent_id, name, created_at, updated_at FROM virtual_folders
         ORDER BY name COLLATE NOCASE, id",
    )
    .fetch_all(db.pool())
    .await
    .map_err(anyhow::Error::from)?;
    let counts = asset_counts(db).await?;

    let mut by_parent: HashMap<Option<String>, Vec<VirtualFolderNodeDTO>> = HashMap::new();
    for (id, parent_id, name, created_at, updated_at) in rows {
        let asset_count = counts.get(&id).copied().unwrap_or(0);
        by_parent
            .entry(parent_id.clone())
            .or_default()
            .push(VirtualFolderNodeDTO {
                id,
                parent_id,
                name,
                created_at,
                updated_at,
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

    Ok(attach(None, &mut by_parent))
}

pub async fn create_folder(
    db: &Db,
    request: CreateVirtualFolderRequest,
) -> Result<VirtualFolderDTO, ApiError> {
    let name = normalize_name(&request.name)?;
    if let Some(parent_id) = request.parent_id.as_deref() {
        ensure_folder_exists(db, parent_id).await?;
    }
    if sibling_name_taken(db, request.parent_id.as_deref(), &name, None).await? {
        return Err(ApiError::InvalidRequest("同级已有同名文件夹".to_string()));
    }

    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let parent_id = request.parent_id.clone();
    let insert_id = id.clone();
    let insert_name = name.clone();
    let insert_now = now.clone();
    let insert_parent = parent_id.clone();

    db.write(move |pool| async move {
        sqlx::query(
            "INSERT INTO virtual_folders (id, parent_id, name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&insert_id)
        .bind(&insert_parent)
        .bind(&insert_name)
        .bind(&insert_now)
        .bind(&insert_now)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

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
    let existing: Option<(Option<String>, String, String, String)> = sqlx::query_as(
        "SELECT parent_id, name, created_at, updated_at FROM virtual_folders WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await
    .map_err(anyhow::Error::from)?;

    let Some((mut parent_id, mut name, created_at, _)) = existing else {
        return Err(ApiError::InvalidRequest("虚拟文件夹不存在".to_string()));
    };

    if let Some(next_name) = request.name.as_deref() {
        name = normalize_name(next_name)?;
    }

    if let Some(next_parent) = request.parent_id {
        if let Some(ref parent) = next_parent {
            ensure_folder_exists(db, parent).await?;
            if would_create_cycle(db, id, parent).await? {
                return Err(ApiError::InvalidRequest(
                    "不能把文件夹移动到自己的子文件夹下".to_string(),
                ));
            }
        }
        parent_id = next_parent;
    }

    if sibling_name_taken(db, parent_id.as_deref(), &name, Some(id)).await? {
        return Err(ApiError::InvalidRequest("同级已有同名文件夹".to_string()));
    }

    let now = now_rfc3339();
    let bind_id = id.to_string();
    let bind_parent = parent_id.clone();
    let bind_name = name.clone();
    let bind_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE virtual_folders SET parent_id = ?, name = ?, updated_at = ? WHERE id = ?",
        )
        .bind(&bind_parent)
        .bind(&bind_name)
        .bind(&bind_now)
        .bind(&bind_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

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
    ensure_folder_exists(db, id).await?;
    let bind_id = id.to_string();
    db.write(move |pool| async move {
        // ON DELETE CASCADE 会清子孙与 members。
        sqlx::query("DELETE FROM virtual_folders WHERE id = ?")
            .bind(&bind_id)
            .execute(&pool)
            .await?;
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
    ensure_folder_exists(db, folder_id).await?;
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
    ensure_folder_exists(db, folder_id).await?;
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
        let members: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM asset_folder_members")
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
}
