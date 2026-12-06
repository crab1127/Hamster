//! 回收站：列出软删素材、还原、彻底删除。
//!
//! 普通删除仍走 [`super::db::delete_asset`]（软删）；本模块负责「已经在回收站里」的操作。

use hdm_api_contract::{AssetDTO, AssetListResponse};
use sqlx::QueryBuilder;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

use super::{
    analysis::{self, JOB_COLOR, JOB_THUMBNAIL},
    color,
    db::{self, ASSET_COLUMNS},
    dto::{self, Pagination},
    search,
};

/// `GET /api/trash`：只返回 `deleted_at IS NOT NULL`，默认按删除时间倒序。
pub async fn list_trash(
    db: &Db,
    page: Option<i64>,
    page_size: Option<i64>,
) -> Result<AssetListResponse, ApiError> {
    let pagination = Pagination::new(page, page_size);
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE deleted_at IS NOT NULL")
        .fetch_one(db.pool())
        .await
        .map_err(anyhow::Error::from)?;

    let mut items_query = QueryBuilder::new(format!("SELECT {ASSET_COLUMNS} FROM assets a"));
    items_query.push(" WHERE a.deleted_at IS NOT NULL");
    items_query.push(" ORDER BY a.deleted_at DESC, a.id DESC");
    items_query.push(" LIMIT ");
    items_query.push_bind(pagination.page_size);
    items_query.push(" OFFSET ");
    items_query.push_bind(pagination.offset());

    let rows = items_query
        .build_query_as::<super::models::AssetRow>()
        .fetch_all(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    let items = dto::load_asset_dtos(db, &rows).await?;

    Ok(AssetListResponse {
        items,
        total,
        page: pagination.page,
        page_size: pagination.page_size,
    })
}

/// 还原：清 `deleted_at`、重建 FTS、补缩略图/颜色任务。
pub async fn restore_asset(db: &Db, id: &str) -> Result<AssetDTO, ApiError> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT file_path, deleted_at FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let Some((file_path, deleted_at)) = row else {
        return Err(ApiError::AssetNotFound);
    };
    if deleted_at.is_none() {
        // 未删除：幂等当作已还原，直接返回详情。
        let asset = db::get_asset(db, id)
            .await?
            .ok_or(ApiError::AssetNotFound)?;
        let items = dto::load_asset_dtos(db, std::slice::from_ref(&asset)).await?;
        return items.into_iter().next().ok_or(ApiError::AssetNotFound);
    }

    let conflict: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM assets WHERE file_path = ? AND deleted_at IS NULL AND id <> ? LIMIT 1",
    )
    .bind(&file_path)
    .bind(id)
    .fetch_optional(db.pool())
    .await
    .map_err(anyhow::Error::from)?;
    if conflict.is_some() {
        return Err(ApiError::AssetPathConflict);
    }

    let now = now_rfc3339();
    let asset_id = id.to_string();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL",
        )
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

    search::reindex_asset(db, id).await?;

    let extension: Option<String> = sqlx::query_scalar("SELECT extension FROM assets WHERE id = ?")
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?
        .flatten();

    // 软删时缩略图行已被清掉，还原后重新入队。
    analysis::enqueue_job(db, id, JOB_THUMBNAIL, 10).await?;
    if color::is_supported_extension(extension.as_deref()) {
        analysis::enqueue_job(db, id, JOB_COLOR, 3).await?;
    }

    let asset = db::get_asset(db, id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;
    let items = dto::load_asset_dtos(db, std::slice::from_ref(&asset)).await?;
    items.into_iter().next().ok_or(ApiError::AssetNotFound)
}

/// 彻底删除：必须已在回收站；可选删磁盘源文件。
pub async fn purge_asset(db: &Db, id: &str, delete_file: bool) -> Result<(), ApiError> {
    let existing: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT file_path, deleted_at FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let Some((file_path, deleted_at)) = existing else {
        return Err(ApiError::AssetNotFound);
    };
    if deleted_at.is_none() {
        return Err(ApiError::InvalidRequest(
            "只能彻底删除回收站中的素材，请先移入回收站".to_string(),
        ));
    }

    let asset_id = id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM analysis_jobs WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        search::remove_from_fts_in(&pool, &asset_id).await?;
        // 字幕 FTS 不在外键体系里，必须手动摘（迭代 21 / D-066）
        sqlx::query("DELETE FROM subtitle_segments_fts WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM subtitle_windows WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        // asset_tags / thumbnails 有 CASCADE 或需手动：缩略图行软删时已清；保险再删一次。
        sqlx::query("DELETE FROM thumbnails WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM assets WHERE id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;

    if delete_file {
        let source = std::path::PathBuf::from(file_path);
        if let Err(error) = tokio::task::spawn_blocking(move || db::delete_source_file(&source)).await
        {
            tracing::warn!(%error, "彻底删除源文件任务失败");
        }
    }

    Ok(())
}

/// 清空回收站：对全部软删记录执行彻底删除。
pub async fn empty_trash(db: &Db, delete_file: bool) -> Result<u64, ApiError> {
    let ids: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM assets WHERE deleted_at IS NOT NULL")
            .fetch_all(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let mut purged = 0_u64;
    for (id,) in ids {
        purge_asset(db, &id, delete_file).await?;
        purged += 1;
    }
    Ok(purged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::now_rfc3339;
    use uuid::Uuid;

    struct Fixture {
        db: Db,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("trash.db")).await.unwrap();
        Fixture { db, _dir: dir }
    }

    async fn insert_live(db: &Db, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, ?, ?, 'png', 10, 0, ?, ?)",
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
    async fn restore_and_purge_roundtrip() {
        let fx = fixture().await;
        let id = insert_live(&fx.db, "a.png").await;
        db::delete_asset(&fx.db, &id, false).await.unwrap();

        let listed = list_trash(&fx.db, Some(1), Some(50)).await.unwrap();
        assert_eq!(listed.total, 1);
        assert_eq!(listed.items[0].id, id);
        assert!(listed.items[0].deleted_at.is_some());

        let restored = restore_asset(&fx.db, &id).await.unwrap();
        assert!(restored.deleted_at.is_none());
        assert_eq!(list_trash(&fx.db, None, None).await.unwrap().total, 0);

        db::delete_asset(&fx.db, &id, false).await.unwrap();
        purge_asset(&fx.db, &id, false).await.unwrap();
        assert!(db::get_asset(&fx.db, &id).await.unwrap().is_none());
        let gone: Option<(String,)> = sqlx::query_as("SELECT id FROM assets WHERE id = ?")
            .bind(&id)
            .fetch_optional(fx.db.pool())
            .await
            .unwrap();
        assert!(gone.is_none());
    }

    #[tokio::test]
    async fn restore_conflicts_when_path_taken() {
        let fx = fixture().await;
        let first = insert_live(&fx.db, "same.png").await;
        db::delete_asset(&fx.db, &first, false).await.unwrap();

        // 同路径新活记录（模拟重新扫描入库）。
        let second = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, 'C:/media/same.png', 'same.png', 'png', 10, 0, ?, ?)",
        )
        .bind(&second)
        .bind(&now)
        .bind(&now)
        .execute(fx.db.pool())
        .await
        .unwrap();

        let err = restore_asset(&fx.db, &first).await.unwrap_err();
        assert!(matches!(err, ApiError::AssetPathConflict));
    }

    #[tokio::test]
    async fn purge_rejects_active_asset() {
        let fx = fixture().await;
        let id = insert_live(&fx.db, "live.png").await;
        let err = purge_asset(&fx.db, &id, false).await.unwrap_err();
        assert!(matches!(err, ApiError::InvalidRequest(_)));
    }
}
