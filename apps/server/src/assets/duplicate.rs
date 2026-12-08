//! 重复检测：按 `full_hash` 分组，找出内容完全相同的素材。
//!
//! 只读接口，不做自动合并——清理交给前端调用批量删除，避免工具替用户决定删哪一份。
//!
//! 判重只看 `full_hash`：`fast_hash` 相同而 `full_hash` 不同属于碰撞，不算重复；
//! `hash_full` 任务还没跑完的素材也不会出现在结果里（宁缺毋滥）。

use std::collections::HashMap;

use hdm_api_contract::{AssetDTO, DuplicateGroup, DuplicateListResponse};
use sqlx::{QueryBuilder, Sqlite};

use crate::{db::Db, error::ApiError};

use super::{db::ASSET_COLUMNS, dto::load_asset_dtos, models::AssetRow};

pub const DEFAULT_PAGE_SIZE: i64 = 20;
pub const MAX_PAGE_SIZE: i64 = 100;
/// 单组最多返回多少条，防止某个哈希被复制了几千次时一次拉爆内存。
pub const MAX_ITEMS_PER_GROUP: i64 = 10;

pub async fn list_duplicates(
    db: &Db,
    page: Option<i64>,
    page_size: Option<i64>,
) -> Result<DuplicateListResponse, ApiError> {
    let page = page.unwrap_or(1);
    let page_size = page_size.unwrap_or(DEFAULT_PAGE_SIZE);

    if page < 1 || page_size < 1 {
        tracing::warn!(page, page_size, "重复检测分页参数非法");
        return Err(ApiError::InvalidFilter);
    }
    let page_size = page_size.min(MAX_PAGE_SIZE);
    let offset = (page - 1) * page_size;

    // 一次算出总组数与浪费空间：每组多出来的 (count-1) 份才是浪费。
    let (total_groups, wasted_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(extra), 0) FROM (
             SELECT (COUNT(*) - 1) * COALESCE(SUM(file_size) / COUNT(*), 0) AS extra
             FROM assets
             WHERE deleted_at IS NULL AND attachment_of IS NULL AND full_hash IS NOT NULL
             GROUP BY full_hash
             HAVING COUNT(*) > 1
         )",
    )
    .fetch_one(db.pool())
    .await
    .map_err(|error| ApiError::Internal(error.into()))?;

    if total_groups == 0 {
        return Ok(DuplicateListResponse {
            groups: Vec::new(),
            total_groups: 0,
            wasted_bytes: 0,
        });
    }

    // 副本多的组排前面：用户先想清掉占空间最多的那批。
    let page_groups: Vec<(String, Option<i64>)> = sqlx::query_as(
        "         SELECT full_hash, MAX(file_size)
         FROM assets
         WHERE deleted_at IS NULL AND attachment_of IS NULL AND full_hash IS NOT NULL
         GROUP BY full_hash
         HAVING COUNT(*) > 1
         ORDER BY COUNT(*) DESC, full_hash ASC
         LIMIT ? OFFSET ?",
    )
    .bind(page_size)
    .bind(offset)
    .fetch_all(db.pool())
    .await
    .map_err(|error| ApiError::Internal(error.into()))?;

    let hashes: Vec<String> = page_groups.iter().map(|(hash, _)| hash.clone()).collect();
    let rows = load_group_rows(db, &hashes).await?;
    let dtos = load_asset_dtos(db, &rows)
        .await
        .map_err(ApiError::Internal)?;

    let mut by_hash: HashMap<String, Vec<AssetDTO>> = HashMap::new();
    for (row, dto) in rows.iter().zip(dtos) {
        if let Some(hash) = &row.full_hash {
            by_hash.entry(hash.clone()).or_default().push(dto);
        }
    }

    let groups = page_groups
        .into_iter()
        .map(|(full_hash, file_size)| DuplicateGroup {
            items: by_hash.remove(&full_hash).unwrap_or_default(),
            full_hash,
            file_size,
        })
        .collect();

    Ok(DuplicateListResponse {
        groups,
        total_groups,
        wasted_bytes,
    })
}

/// 取每组前 [`MAX_ITEMS_PER_GROUP`] 条。
///
/// 用 `ROW_NUMBER()` 在库里截断，而不是把整组拉回来再切——重复素材可能有上千份。
async fn load_group_rows(db: &Db, hashes: &[String]) -> Result<Vec<AssetRow>, ApiError> {
    if hashes.is_empty() {
        return Ok(Vec::new());
    }

    let mut query = QueryBuilder::new(format!(
        "SELECT * FROM (
             SELECT {ASSET_COLUMNS},
                    ROW_NUMBER() OVER (
                        PARTITION BY a.full_hash ORDER BY a.created_at ASC, a.id ASC
                    ) AS rn
             FROM assets a
             WHERE a.deleted_at IS NULL AND a.attachment_of IS NULL AND a.full_hash IN "
    ));
    push_in_list(&mut query, hashes);
    query.push(") WHERE rn <= ");
    query.push_bind(MAX_ITEMS_PER_GROUP);

    query
        .build_query_as::<AssetRow>()
        .fetch_all(db.pool())
        .await
        .map_err(|error| ApiError::Internal(error.into()))
}

fn push_in_list(query: &mut QueryBuilder<'_, Sqlite>, values: &[String]) {
    query.push("(");
    let mut separated = query.separated(", ");
    for value in values {
        separated.push_bind(value.clone());
    }
    separated.push_unseparated(")");
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use uuid::Uuid;

    use super::*;
    use crate::utils::now_rfc3339;

    struct Fixture {
        db: Db,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("duplicate.db")).await.unwrap();
        Fixture { db, _dir: dir }
    }

    async fn insert_asset(db: &Db, name: &str, full_hash: Option<&str>, file_size: i64) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, full_hash,
                                 usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'png', ?, ?, 0, ?, ?)",
        )
        .bind(&id)
        .bind(format!("C:/media/{name}"))
        .bind(name)
        .bind(file_size)
        .bind(full_hash)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    async fn mark_deleted(db: &Db, id: &str) {
        sqlx::query("UPDATE assets SET deleted_at = ? WHERE id = ?")
            .bind(now_rfc3339())
            .bind(id)
            .execute(db.pool())
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn identical_hashes_form_one_group() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", Some("hash-1"), 100).await;
        let b = insert_asset(&fx.db, "b.png", Some("hash-1"), 100).await;
        let c = insert_asset(&fx.db, "c.png", Some("hash-1"), 100).await;
        insert_asset(&fx.db, "solo.png", Some("hash-2"), 50).await;

        let response = list_duplicates(&fx.db, None, None).await.unwrap();

        assert_eq!(response.total_groups, 1, "单条不入组");
        assert_eq!(response.groups.len(), 1);
        assert_eq!(response.groups[0].full_hash, "hash-1");
        assert_eq!(response.groups[0].items.len(), 3);
        assert_eq!(response.groups[0].file_size, Some(100));
        assert_eq!(response.wasted_bytes, 200, "3 条多出 2 份");

        let ids: HashSet<&str> = response.groups[0]
            .items
            .iter()
            .map(|i| i.id.as_str())
            .collect();
        for id in [&a, &b, &c] {
            assert!(ids.contains(id.as_str()));
        }
    }

    #[tokio::test]
    async fn assets_without_full_hash_are_ignored() {
        let fx = fixture().await;
        insert_asset(&fx.db, "a.png", None, 100).await;
        insert_asset(&fx.db, "b.png", None, 100).await;

        let response = list_duplicates(&fx.db, None, None).await.unwrap();
        assert_eq!(response.total_groups, 0);
        assert_eq!(response.wasted_bytes, 0);
        assert!(response.groups.is_empty());
    }

    #[tokio::test]
    async fn soft_deleted_copies_are_excluded() {
        let fx = fixture().await;
        insert_asset(&fx.db, "a.png", Some("hash-1"), 100).await;
        let deleted = insert_asset(&fx.db, "b.png", Some("hash-1"), 100).await;
        mark_deleted(&fx.db, &deleted).await;

        let response = list_duplicates(&fx.db, None, None).await.unwrap();
        assert_eq!(response.total_groups, 0, "只剩一条未删除，不算重复");
    }

    #[tokio::test]
    async fn each_group_is_capped_at_ten_items() {
        let fx = fixture().await;
        for index in 0..12 {
            insert_asset(&fx.db, &format!("copy-{index}.png"), Some("hash-1"), 10).await;
        }

        let response = list_duplicates(&fx.db, None, None).await.unwrap();
        assert_eq!(response.total_groups, 1);
        assert_eq!(
            response.groups[0].items.len() as i64,
            MAX_ITEMS_PER_GROUP,
            "单组最多返回 10 条"
        );
        assert_eq!(response.wasted_bytes, 110, "浪费字节按全量算，不受截断影响");
    }

    #[tokio::test]
    async fn pagination_and_invalid_page_are_handled() {
        let fx = fixture().await;
        // 3 组重复，每组 2 条
        for group in 0..3 {
            let hash = format!("hash-{group}");
            insert_asset(&fx.db, &format!("g{group}-a.png"), Some(&hash), 100).await;
            insert_asset(&fx.db, &format!("g{group}-b.png"), Some(&hash), 100).await;
        }

        let first = list_duplicates(&fx.db, Some(1), Some(2)).await.unwrap();
        assert_eq!(first.total_groups, 3);
        assert_eq!(first.groups.len(), 2, "每页 2 组");

        let second = list_duplicates(&fx.db, Some(2), Some(2)).await.unwrap();
        assert_eq!(second.groups.len(), 1);

        assert!(matches!(
            list_duplicates(&fx.db, Some(0), None).await,
            Err(ApiError::InvalidFilter)
        ));
        assert!(matches!(
            list_duplicates(&fx.db, None, Some(0)).await,
            Err(ApiError::InvalidFilter)
        ));
    }
}
