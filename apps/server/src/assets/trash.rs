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
pub async fn restore_asset(
    db: &Db,
    global: &Db,
    library_id: &str,
    id: &str,
) -> Result<AssetDTO, ApiError> {
    let row: Option<(String, String, Option<String>)> =
        sqlx::query_as("SELECT file_path, asset_kind, deleted_at FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let Some((file_path, asset_kind, deleted_at)) = row else {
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

    // 冲突检查按种类来：本地文件看路径，链接看网址，摘录不查重
    // （空 file_path 会让所有摘录互相判冲突）。
    let conflict: Option<(String,)> = match asset_kind.as_str() {
        "file" => sqlx::query_as(
            "SELECT id FROM assets WHERE file_path = ? AND deleted_at IS NULL AND id <> ? LIMIT 1",
        )
        .bind(&file_path)
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?,
        "link" => sqlx::query_as(
            "SELECT id FROM assets
                 WHERE source_url = ? AND asset_kind = 'link' AND deleted_at IS NULL AND id <> ?
                 LIMIT 1",
        )
        .bind(&file_path)
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?,
        _ => None,
    };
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

    let asset_kind: String =
        sqlx::query_scalar::<_, String>("SELECT asset_kind FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?
            .unwrap_or_default();

    // 链接 / 摘录没有缩略图与主色，还原时不必入队（否则只会攒失败任务）。
    if asset_kind == "file" {
        let extension: Option<String> =
            sqlx::query_scalar("SELECT extension FROM assets WHERE id = ?")
                .bind(id)
                .fetch_optional(db.pool())
                .await
                .map_err(anyhow::Error::from)?
                .flatten();
        // 软删时缩略图行已被清掉，还原后重新入队。
        analysis::enqueue_job(global, library_id, id, JOB_THUMBNAIL, 10).await?;
        if color::is_supported_extension(extension.as_deref()) {
            analysis::enqueue_job(global, library_id, id, JOB_COLOR, 3).await?;
        }
    }

    let asset = db::get_asset(db, id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;
    let items = dto::load_asset_dtos(db, std::slice::from_ref(&asset)).await?;
    items.into_iter().next().ok_or(ApiError::AssetNotFound)
}

/// 彻底删除：必须已在回收站；可选删磁盘源文件。
pub async fn purge_asset(
    db: &Db,
    global: &Db,
    library_id: &str,
    id: &str,
    delete_file: bool,
) -> Result<(), ApiError> {
    let existing: Option<(String, String, Option<String>)> =
        sqlx::query_as("SELECT file_path, asset_kind, deleted_at FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(anyhow::Error::from)?;

    let Some((file_path, asset_kind, deleted_at)) = existing else {
        return Err(ApiError::AssetNotFound);
    };
    if deleted_at.is_none() {
        return Err(ApiError::InvalidRequest(
            "只能彻底删除回收站中的素材，请先移入回收站".to_string(),
        ));
    }

    // 剪藏配图（内联附件）不参与浏览，主素材一删就再没人能看见，文件也不该留在盘上。
    purge_row(db, global, library_id, id).await?;
    if delete_file && asset_kind == "file" {
        remove_source(file_path).await;
    }

    // 主素材删完之后再收一次孤儿附件——此时它已经不在库里，
    // 「是否还有活素材引用这张图」的判断才准确（共用图片不能误删）。
    for (attachment_id, path) in orphan_attachments(db).await? {
        purge_row(db, global, library_id, &attachment_id).await?;
        if delete_file {
            if let Some(path) = path {
                remove_source(path).await;
            }
        }
    }

    Ok(())
}

/// 删文件；失败只告警，回收站清理不该因为一个文件删不掉就整体失败。
async fn remove_source(path: String) {
    let source = std::path::PathBuf::from(path);
    if let Err(error) = tokio::task::spawn_blocking(move || db::delete_source_file(&source)).await {
        tracing::warn!(%error, "彻底删除源文件任务失败");
    }
}

/// 已经没人能看见的内联附件（迭代 26）：宿主行彻底不存在，且没有活素材在正文里引用。
///
/// 两种来源都会命中：刚被彻底删掉的主素材的配图，以及上次因为「另一篇还在用」而留下的
/// 共用图片——等那篇也删干净后，它就成孤儿了。
///
/// 宿主**只是进了回收站**（行还在）时不算孤儿：用户可能还要还原。
async fn orphan_attachments(db: &Db) -> Result<Vec<(String, Option<String>)>, ApiError> {
    sqlx::query_as(
        "SELECT c.id, c.file_path FROM assets c
         WHERE c.attachment_of IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM assets p WHERE p.id = c.attachment_of)
           AND NOT EXISTS (
               SELECT 1 FROM assets x
               WHERE x.deleted_at IS NULL
                 AND x.attachment_of IS NULL
                 AND x.content LIKE '%mf-asset://' || c.id || '%'
           )",
    )
    .fetch_all(db.pool())
    .await
    .map_err(|error| ApiError::Internal(error.into()))
}

/// 删掉一行素材的库内痕迹（任务、FTS、字幕、缩略图、行本身），不碰磁盘。
async fn purge_row(db: &Db, global: &Db, library_id: &str, asset_id: &str) -> Result<(), ApiError> {
    let _ = analysis::delete_all_jobs_for_asset(global, library_id, asset_id).await;
    let asset_id = asset_id.to_string();
    db.write(move |pool| async move {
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
        // 缩略图已内联进 assets，随 DELETE FROM assets 一并消失（迭代 46）。
        sqlx::query("DELETE FROM assets WHERE id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;
    Ok(())
}

/// 清空回收站：对全部软删记录执行彻底删除。
pub async fn empty_trash(
    db: &Db,
    global: &Db,
    library_id: &str,
    delete_file: bool,
) -> Result<u64, ApiError> {
    let ids: Vec<(String,)> = sqlx::query_as("SELECT id FROM assets WHERE deleted_at IS NOT NULL")
        .fetch_all(db.pool())
        .await
        .map_err(anyhow::Error::from)?;

    let mut purged = 0_u64;
    for (id,) in ids {
        // 主素材彻底删除时会顺带清掉孤儿附件，等轮到附件自己时行可能已经没了。
        let still_there: Option<(String,)> =
            sqlx::query_as("SELECT id FROM assets WHERE id = ? AND deleted_at IS NOT NULL")
                .bind(&id)
                .fetch_optional(db.pool())
                .await
                .map_err(anyhow::Error::from)?;
        if still_there.is_none() {
            continue;
        }
        purge_asset(db, global, library_id, &id, delete_file).await?;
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
        global: Db,
        library_id: String,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let fx = crate::test_support::dual_db().await;
        Fixture {
            db: fx.library,
            global: fx.global,
            library_id: fx.library_id,
            _dir: fx.dir,
        }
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
        db::delete_asset(&fx.db, &fx.global, &fx.library_id, &id, false)
            .await
            .unwrap();

        let listed = list_trash(&fx.db, Some(1), Some(50)).await.unwrap();
        assert_eq!(listed.total, 1);
        assert_eq!(listed.items[0].id, id);
        assert!(listed.items[0].deleted_at.is_some());

        let restored = restore_asset(&fx.db, &fx.global, &fx.library_id, &id)
            .await
            .unwrap();
        assert!(restored.deleted_at.is_none());
        assert_eq!(list_trash(&fx.db, None, None).await.unwrap().total, 0);

        db::delete_asset(&fx.db, &fx.global, &fx.library_id, &id, false)
            .await
            .unwrap();
        purge_asset(&fx.db, &fx.global, &fx.library_id, &id, false)
            .await
            .unwrap();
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
        db::delete_asset(&fx.db, &fx.global, &fx.library_id, &first, false)
            .await
            .unwrap();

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

        let err = restore_asset(&fx.db, &fx.global, &fx.library_id, &first)
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::AssetPathConflict));
    }

    #[tokio::test]
    async fn purge_rejects_active_asset() {
        let fx = fixture().await;
        let id = insert_live(&fx.db, "live.png").await;
        let err = purge_asset(&fx.db, &fx.global, &fx.library_id, &id, false)
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::InvalidRequest(_)));
    }

    /// 插一条剪藏（link + 正文）与一条 file 素材（可指定归属的附件）。
    async fn insert_clip(db: &Db, id: &str, content: &str) {
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, asset_kind, file_path, file_name, content, usage_status,
                                 created_at, updated_at)
             VALUES (?, 'link', 'https://example.com/post', ?, ?, 0, ?, ?)",
        )
        .bind(id)
        .bind(id)
        .bind(content)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
    }

    async fn insert_attachment(db: &Db, id: &str, parent: &str) {
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, attachment_of,
                                 usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'png', 10, ?, 0, ?, ?)",
        )
        .bind(id)
        .bind(format!("C:/media/{id}.png"))
        .bind(id)
        .bind(parent)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
    }

    async fn row_exists(db: &Db, id: &str) -> bool {
        let found: Option<(String,)> = sqlx::query_as("SELECT id FROM assets WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .unwrap();
        found.is_some()
    }

    #[tokio::test]
    async fn purge_takes_attachments_but_keeps_shared_images() {
        let fx = fixture().await;
        insert_clip(
            &fx.db,
            "clip-a",
            "![x](mf-asset://img-shared) ![y](mf-asset://img-only-a)",
        )
        .await;
        insert_clip(&fx.db, "clip-b", "![x](mf-asset://img-shared)").await;
        insert_attachment(&fx.db, "img-shared", "clip-a").await;
        insert_attachment(&fx.db, "img-only-a", "clip-a").await;

        db::delete_asset(&fx.db, &fx.global, &fx.library_id, "clip-a", false)
            .await
            .unwrap();
        purge_asset(&fx.db, &fx.global, &fx.library_id, "clip-a", false)
            .await
            .unwrap();

        assert!(!row_exists(&fx.db, "clip-a").await);
        assert!(
            !row_exists(&fx.db, "img-only-a").await,
            "只被这篇剪藏引用的配图应该跟着消失"
        );
        assert!(
            row_exists(&fx.db, "img-shared").await,
            "另一篇剪藏还在用的图必须留着，否则那边正文变裂图"
        );

        // 后一篇也删掉后，共用的图才成为孤儿。
        db::delete_asset(&fx.db, &fx.global, &fx.library_id, "clip-b", false)
            .await
            .unwrap();
        purge_asset(&fx.db, &fx.global, &fx.library_id, "clip-b", false)
            .await
            .unwrap();
        assert!(!row_exists(&fx.db, "img-shared").await);
    }

    #[tokio::test]
    async fn empty_trash_survives_cascaded_attachments() {
        let fx = fixture().await;
        insert_clip(&fx.db, "clip-c", "![x](mf-asset://img-c)").await;
        insert_attachment(&fx.db, "img-c", "clip-c").await;

        db::delete_asset(&fx.db, &fx.global, &fx.library_id, "clip-c", false)
            .await
            .unwrap();
        db::delete_asset(&fx.db, &fx.global, &fx.library_id, "img-c", false)
            .await
            .unwrap();

        // 两条都在回收站：清理 clip-c 时会把 img-c 一起带走，轮到 img-c 时行已不存在。
        // 遍历顺序不定，无论谁先被处理都不该报错，最终两行都得没。
        let purged = empty_trash(&fx.db, &fx.global, &fx.library_id, false)
            .await
            .unwrap();
        assert!(purged >= 1);
        assert!(!row_exists(&fx.db, "img-c").await);
        assert!(!row_exists(&fx.db, "clip-c").await);
    }
}
