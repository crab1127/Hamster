//! 标签：CRUD 与素材打标 / 移除。
//!
//! 约定：
//! - 标签名 **trim 后**原样保存，不做小写化（中文无大小写，英文保留用户写法）；
//! - 重名由 `tags.name` 的唯一索引兜底，冲突统一映射成 409 `DUPLICATE_TAG`；
//! - 打标是"整单语义"：请求里有一个 tag_id 不存在就整体 404，不做部分成功；
//! - 打标 / 移除是幂等的，重复调用返回 204。
//!
//! FTS 维护：标签是 `assets_fts.tags_text` 的唯一来源，所以改名、删除、打标、移除
//! 都要重建受影响素材的索引。重建一律在**同一个 `Db::write` 闭包**里做
//! （`search::*_in`，接收 `&SqlitePool`）——`Db::write` 不可重入，不能再调一次。

use std::collections::HashSet;

use hdm_api_contract::{
    ClearTagAssociationsResponse, CreateTagRequest, MergeTagsRequest, MergeTagsResponse, TagDTO,
    UpdateTagRequest,
};
use uuid::Uuid;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

use super::{db as asset_db, models::TagRow, search};

/// 与 migration 里的默认值保持一致。
pub const DEFAULT_TAG_COLOR: &str = "#666666";
/// 标签名长度上限（按字符计，不是字节）。
pub const MAX_TAG_NAME_CHARS: usize = 64;

/// `#rrggbb`，不接受简写与颜色名。
fn is_valid_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|byte| byte.is_ascii_hexdigit())
}

fn normalize_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(ApiError::InvalidTagName("标签名不能为空".to_string()));
    }
    if name.chars().count() > MAX_TAG_NAME_CHARS {
        return Err(ApiError::InvalidTagName(format!(
            "标签名不能超过 {MAX_TAG_NAME_CHARS} 个字符"
        )));
    }
    Ok(name.to_string())
}

/// `None` / 空串取默认色；非法格式报 400。
fn normalize_color(raw: Option<&str>) -> Result<String, ApiError> {
    match raw.map(str::trim) {
        None | Some("") => Ok(DEFAULT_TAG_COLOR.to_string()),
        Some(value) if is_valid_color(value) => Ok(value.to_ascii_lowercase()),
        Some(value) => Err(ApiError::InvalidTagName(format!(
            "颜色必须是 #rrggbb 格式: {value}"
        ))),
    }
}

/// 唯一索引冲突是"重名"，其余错误按内部错误处理。
fn map_write_error(error: anyhow::Error) -> ApiError {
    if let Some(sqlx::Error::Database(database)) = error.downcast_ref::<sqlx::Error>() {
        if database.is_unique_violation() {
            return ApiError::DuplicateTag;
        }
    }
    ApiError::Internal(error)
}

pub async fn list_tags(db: &Db) -> anyhow::Result<Vec<TagDTO>> {
    // `color` 列允许 NULL（migration 里只有 DEFAULT），读取时兜底，避免 FromRow 失败。
    // asset_count 只计未软删素材，和库列表可见范围一致。
    let rows = sqlx::query_as::<_, (String, String, Option<String>, i64)>(
        "SELECT t.id, t.name, t.color,
                (SELECT COUNT(*) FROM asset_tags at
                 JOIN assets a ON a.id = at.asset_id AND a.deleted_at IS NULL
                 WHERE at.tag_id = t.id) AS asset_count
         FROM tags t
         ORDER BY t.name COLLATE NOCASE, t.id",
    )
    .fetch_all(db.pool())
    .await?;

    Ok(rows
        .into_iter()
        .map(|(id, name, color, asset_count)| TagDTO {
            id,
            name,
            color: color.unwrap_or_else(|| DEFAULT_TAG_COLOR.to_string()),
            asset_count,
        })
        .collect())
}

pub async fn create_tag(db: &Db, request: CreateTagRequest) -> Result<TagDTO, ApiError> {
    let name = normalize_name(&request.name)?;
    let color = normalize_color(request.color.as_deref())?;

    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let insert_id = id.clone();
    let insert_name = name.clone();
    let insert_color = color.clone();

    db.write(move |pool| async move {
        sqlx::query("INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, ?, ?)")
            .bind(&insert_id)
            .bind(&insert_name)
            .bind(&insert_color)
            .bind(&now)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
    .map_err(map_write_error)?;

    Ok(TagDTO {
        id,
        name,
        color,
        asset_count: 0,
    })
}

pub async fn update_tag(db: &Db, id: &str, request: UpdateTagRequest) -> Result<TagDTO, ApiError> {
    let current = get_tag(db, id).await?.ok_or(ApiError::TagNotFound)?;

    let name = match request.name.as_deref() {
        Some(raw) => Some(normalize_name(raw)?),
        None => None,
    };
    let color = match request.color.as_deref() {
        Some(raw) => Some(normalize_color(Some(raw))?),
        None => None,
    };

    if name.is_none() && color.is_none() {
        return Err(ApiError::InvalidFilter);
    }

    let previous_name = current.name.clone();
    let next_name = name.unwrap_or(current.name);
    let next_color = color.unwrap_or(current.color);
    let renamed = next_name != previous_name;

    let update_id = id.to_string();
    let reindex_tag = id.to_string();
    let bind_name = next_name.clone();
    let bind_color = next_color.clone();

    db.write(move |pool| async move {
        let affected = sqlx::query("UPDATE tags SET name = ?, color = ? WHERE id = ?")
            .bind(&bind_name)
            .bind(&bind_color)
            .bind(&update_id)
            .execute(&pool)
            .await?
            .rows_affected();

        if affected == 0 {
            return Err(anyhow::anyhow!("标签在更新过程中消失: {update_id}"));
        }

        // 改名后旧名字还留在 FTS 里，必须把该标签下所有素材重建一遍。
        if renamed {
            let asset_ids = search::asset_ids_with_tag_in(&pool, &reindex_tag).await?;
            search::reindex_assets_in(&pool, &asset_ids).await?;
        }
        Ok(())
    })
    .await
    .map_err(map_write_error)?;

    Ok(TagDTO {
        id: id.to_string(),
        name: next_name,
        color: next_color,
        asset_count: 0,
    })
}

/// 只清关联、保留标签本身；受影响素材会重建 FTS。
pub async fn clear_tag_associations(
    db: &Db,
    id: &str,
) -> Result<ClearTagAssociationsResponse, ApiError> {
    let tag_id = id.to_string();
    let cleared = db
        .write(move |pool| async move {
            let exists: Option<(String,)> =
                sqlx::query_as("SELECT id FROM tags WHERE id = ?")
                    .bind(&tag_id)
                    .fetch_optional(&pool)
                    .await?;
            if exists.is_none() {
                return Ok(None);
            }

            let asset_ids = search::asset_ids_with_tag_in(&pool, &tag_id).await?;
            let result = sqlx::query("DELETE FROM asset_tags WHERE tag_id = ?")
                .bind(&tag_id)
                .execute(&pool)
                .await?;
            search::reindex_assets_in(&pool, &asset_ids).await?;
            Ok(Some(result.rows_affected() as i64))
        })
        .await?;

    match cleared {
        Some(cleared) => Ok(ClearTagAssociationsResponse { cleared }),
        None => Err(ApiError::TagNotFound),
    }
}

/// 把 source 上的素材关联迁到 target，再删除 source 标签（级联清旧关联）。
pub async fn merge_tags(
    db: &Db,
    request: MergeTagsRequest,
) -> Result<MergeTagsResponse, ApiError> {
    let target_id = request.target_id.trim().to_string();
    if target_id.is_empty() {
        return Err(ApiError::InvalidFilter);
    }

    let mut source_ids: Vec<String> = request
        .source_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty() && *id != target_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    source_ids.sort();

    if source_ids.is_empty() {
        return Err(ApiError::InvalidFilter);
    }

    get_tag(db, &target_id)
        .await?
        .ok_or(ApiError::TagNotFound)?;

    for source_id in &source_ids {
        get_tag(db, source_id)
            .await?
            .ok_or(ApiError::TagNotFound)?;
    }

    let merge_target = target_id.clone();
    let merge_sources = source_ids.clone();
    let (moved, deleted_sources) = db
        .write(move |pool| async move {
            let mut moved: i64 = 0;
            let mut affected: HashSet<String> = HashSet::new();

            for source_id in &merge_sources {
                let asset_ids = search::asset_ids_with_tag_in(&pool, source_id).await?;
                for asset_id in &asset_ids {
                    let result = sqlx::query(
                        "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?, ?)",
                    )
                    .bind(asset_id)
                    .bind(&merge_target)
                    .execute(&pool)
                    .await?;
                    moved += result.rows_affected() as i64;
                    affected.insert(asset_id.clone());
                }
            }

            let mut deleted_sources: i64 = 0;
            for source_id in &merge_sources {
                let result = sqlx::query("DELETE FROM tags WHERE id = ?")
                    .bind(source_id)
                    .execute(&pool)
                    .await?;
                deleted_sources += result.rows_affected() as i64;
            }

            let asset_ids: Vec<String> = affected.into_iter().collect();
            search::reindex_assets_in(&pool, &asset_ids).await?;
            Ok((moved, deleted_sources))
        })
        .await?;

    Ok(MergeTagsResponse {
        moved,
        deleted_sources,
    })
}

/// 级联删除 `asset_tags` 由外键 `ON DELETE CASCADE` 完成（连接已开启 `foreign_keys`）。
pub async fn delete_tag(db: &Db, id: &str) -> Result<(), ApiError> {
    let tag_id = id.to_string();
    let affected = db
        .write(move |pool| async move {
            // 关系会被级联删掉，所以受影响素材要在删除前取。
            let asset_ids = search::asset_ids_with_tag_in(&pool, &tag_id).await?;

            let result = sqlx::query("DELETE FROM tags WHERE id = ?")
                .bind(&tag_id)
                .execute(&pool)
                .await?;
            if result.rows_affected() == 0 {
                return Ok(0);
            }

            // FTS 里还留着已删标签的名字，重建这些素材的索引。
            search::reindex_assets_in(&pool, &asset_ids).await?;
            Ok(result.rows_affected())
        })
        .await?;

    if affected == 0 {
        return Err(ApiError::TagNotFound);
    }
    Ok(())
}

async fn get_tag(db: &Db, id: &str) -> anyhow::Result<Option<TagRow>> {
    Ok(
        sqlx::query_as::<_, TagRow>("SELECT id, name, color, created_at FROM tags WHERE id = ?")
            .bind(id)
            .fetch_optional(db.pool())
            .await?,
    )
}

/// 素材的标签列表；素材不存在（含已软删）→ 404。
pub async fn list_asset_tags(db: &Db, asset_id: &str) -> Result<Vec<TagDTO>, ApiError> {
    ensure_asset_exists(db, asset_id).await?;
    let ids = [asset_id.to_string()];
    let mut map = asset_db::load_tags_for_assets(db, &ids).await?;
    Ok(map.remove(asset_id).unwrap_or_default())
}

/// 整单打标：任一 `tag_id` 不存在就 404，不做部分成功。
pub async fn attach_tags(db: &Db, asset_id: &str, tag_ids: &[String]) -> Result<(), ApiError> {
    ensure_asset_exists(db, asset_id).await?;

    // 去重后再校验，避免同一 id 重复出现在 IN 里。
    let unique: Vec<String> = tag_ids
        .iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    if unique.is_empty() {
        return Ok(());
    }

    let placeholders = std::iter::repeat_n("?", unique.len())
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!("SELECT id FROM tags WHERE id IN ({placeholders})");
    let mut query = sqlx::query_scalar::<_, String>(&sql);
    for id in &unique {
        query = query.bind(id);
    }
    let found: HashSet<String> = query
        .fetch_all(db.pool())
        .await
        .map_err(anyhow::Error::from)?
        .into_iter()
        .collect();

    if found.len() != unique.len() {
        return Err(ApiError::TagNotFound);
    }

    let bind_asset = asset_id.to_string();
    db.write(move |pool| async move {
        let mut transaction = pool.begin().await?;
        for tag_id in &unique {
            sqlx::query("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?, ?)")
                .bind(&bind_asset)
                .bind(tag_id)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;

        // 整单只重建一次索引（不是每个标签一次）。
        search::reindex_asset_in(&pool, &bind_asset).await?;
        Ok(())
    })
    .await?;

    Ok(())
}

/// 移除标签；关系本来就不存在也算成功（幂等）。
pub async fn detach_tag(db: &Db, asset_id: &str, tag_id: &str) -> Result<(), ApiError> {
    ensure_asset_exists(db, asset_id).await?;

    let bind_asset = asset_id.to_string();
    let bind_tag = tag_id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = ?")
            .bind(&bind_asset)
            .bind(&bind_tag)
            .execute(&pool)
            .await?;
        search::reindex_asset_in(&pool, &bind_asset).await?;
        Ok(())
    })
    .await?;

    Ok(())
}

async fn ensure_asset_exists(db: &Db, asset_id: &str) -> Result<(), ApiError> {
    match asset_db::get_asset(db, asset_id).await? {
        Some(_) => Ok(()),
        None => Err(ApiError::AssetNotFound),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        db: Db,
        dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("tags.db")).await.unwrap();
        Fixture { db, dir }
    }

    async fn insert_asset(db: &Db, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        let path = format!("C:/assets/{name}");
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'png', 10, 0, ?, ?)",
        )
        .bind(&id)
        .bind(&path)
        .bind(name)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    fn create(name: &str, color: Option<&str>) -> CreateTagRequest {
        CreateTagRequest {
            name: name.to_string(),
            color: color.map(ToString::to_string),
        }
    }

    #[test]
    fn color_validation_accepts_only_six_digit_hex() {
        assert!(is_valid_color("#ff5722"));
        assert!(is_valid_color("#FF5722"));
        assert!(!is_valid_color("ff5722"));
        assert!(!is_valid_color("#fff"));
        assert!(!is_valid_color("#gggggg"));
        assert_eq!(normalize_color(None).unwrap(), DEFAULT_TAG_COLOR);
        assert_eq!(normalize_color(Some("  ")).unwrap(), DEFAULT_TAG_COLOR);
        assert_eq!(normalize_color(Some("#AABBCC")).unwrap(), "#aabbcc");
        assert!(normalize_color(Some("red")).is_err());
    }

    #[test]
    fn name_is_trimmed_and_length_limited() {
        assert_eq!(normalize_name("  美食  ").unwrap(), "美食");
        assert!(normalize_name("   ").is_err());
        assert!(normalize_name(&"字".repeat(MAX_TAG_NAME_CHARS)).is_ok());
        assert!(normalize_name(&"字".repeat(MAX_TAG_NAME_CHARS + 1)).is_err());
    }

    #[tokio::test]
    async fn create_list_and_duplicate() {
        let fx = fixture().await;

        let tag = create_tag(&fx.db, create("  美食 ", Some("#FF5722")))
            .await
            .unwrap();
        assert_eq!(tag.name, "美食");
        assert_eq!(tag.color, "#ff5722");

        // 重名（trim 后相同）必须 409。
        let duplicate = create_tag(&fx.db, create("美食", None)).await;
        assert!(matches!(duplicate, Err(ApiError::DuplicateTag)));

        create_tag(&fx.db, create("BGM", None)).await.unwrap();
        let tags = list_tags(&fx.db).await.unwrap();
        assert_eq!(tags.len(), 2);
        assert_eq!(tags[0].name, "BGM", "按名字不区分大小写排序");
        assert_eq!(tags[1].color, "#ff5722");
    }

    #[tokio::test]
    async fn invalid_input_is_rejected_before_write() {
        let fx = fixture().await;
        assert!(matches!(
            create_tag(&fx.db, create("   ", None)).await,
            Err(ApiError::InvalidTagName(_))
        ));
        assert!(matches!(
            create_tag(&fx.db, create("红", Some("red"))).await,
            Err(ApiError::InvalidTagName(_))
        ));
        assert_eq!(list_tags(&fx.db).await.unwrap().len(), 0);
    }

    #[tokio::test]
    async fn update_renames_and_rejects_empty_patch() {
        let fx = fixture().await;
        let tag = create_tag(&fx.db, create("旧名", None)).await.unwrap();

        let empty = update_tag(
            &fx.db,
            &tag.id,
            UpdateTagRequest {
                name: None,
                color: None,
            },
        )
        .await;
        assert!(matches!(empty, Err(ApiError::InvalidFilter)));

        let renamed = update_tag(
            &fx.db,
            &tag.id,
            UpdateTagRequest {
                name: Some(" 新名 ".to_string()),
                color: Some("#112233".to_string()),
            },
        )
        .await
        .unwrap();
        assert_eq!(renamed.name, "新名");
        assert_eq!(renamed.color, "#112233");

        let missing = update_tag(
            &fx.db,
            "no-such-id",
            UpdateTagRequest {
                name: Some("x".to_string()),
                color: None,
            },
        )
        .await;
        assert!(matches!(missing, Err(ApiError::TagNotFound)));
    }

    #[tokio::test]
    async fn update_to_existing_name_conflicts() {
        let fx = fixture().await;
        let food = create_tag(&fx.db, create("美食", None)).await.unwrap();
        create_tag(&fx.db, create("风景", None)).await.unwrap();

        let conflict = update_tag(
            &fx.db,
            &food.id,
            UpdateTagRequest {
                name: Some("风景".to_string()),
                color: None,
            },
        )
        .await;
        assert!(matches!(conflict, Err(ApiError::DuplicateTag)));
    }

    #[tokio::test]
    async fn delete_removes_tag_and_relations() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "a.png").await;
        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();
        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();

        delete_tag(&fx.db, &tag.id).await.unwrap();

        let relations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_tags")
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(relations, 0, "外键级联应清掉关系");

        assert!(matches!(
            delete_tag(&fx.db, &tag.id).await,
            Err(ApiError::TagNotFound)
        ));
    }

    #[tokio::test]
    async fn attach_is_idempotent_and_validates_all_ids() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "b.png").await;
        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();

        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();
        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();

        let relations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_tags")
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(relations, 1, "重复打标不能产生重复行");

        // 混入一个不存在的 id → 整单失败，不能部分写入。
        let other = create_tag(&fx.db, create("风景", None)).await.unwrap();
        let failed = attach_tags(
            &fx.db,
            &asset_id,
            &[other.id.clone(), "no-such-tag".to_string()],
        )
        .await;
        assert!(matches!(failed, Err(ApiError::TagNotFound)));

        let relations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_tags")
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(relations, 1, "失败的整单请求不应写入任何行");
    }

    #[tokio::test]
    async fn attach_to_missing_asset_is_404() {
        let fx = fixture().await;
        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();

        let result = attach_tags(&fx.db, "no-such-asset", std::slice::from_ref(&tag.id)).await;
        assert!(matches!(result, Err(ApiError::AssetNotFound)));
    }

    #[tokio::test]
    async fn detach_is_idempotent() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "c.png").await;
        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();
        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();

        detach_tag(&fx.db, &asset_id, &tag.id).await.unwrap();
        detach_tag(&fx.db, &asset_id, &tag.id).await.unwrap();

        let tags = list_asset_tags(&fx.db, &asset_id).await.unwrap();
        assert!(tags.is_empty());
    }

    #[tokio::test]
    async fn list_asset_tags_returns_only_attached() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "d.png").await;
        let food = create_tag(&fx.db, create("美食", Some("#ff5722")))
            .await
            .unwrap();
        create_tag(&fx.db, create("风景", None)).await.unwrap();
        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&food.id))
            .await
            .unwrap();

        let tags = list_asset_tags(&fx.db, &asset_id).await.unwrap();
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].name, "美食");

        assert!(matches!(
            list_asset_tags(&fx.db, "no-such-asset").await,
            Err(ApiError::AssetNotFound)
        ));
    }

    #[tokio::test]
    async fn tag_changes_keep_fts_in_sync() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "a.png").await;

        async fn tags_text(db: &Db, asset_id: &str) -> Option<String> {
            sqlx::query_scalar("SELECT tags_text FROM assets_fts WHERE asset_id = ?")
                .bind(asset_id)
                .fetch_optional(db.pool())
                .await
                .unwrap()
        }

        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();
        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();
        assert_eq!(tags_text(&fx.db, &asset_id).await.as_deref(), Some("美食"));

        update_tag(
            &fx.db,
            &tag.id,
            UpdateTagRequest {
                name: Some("晚餐".to_string()),
                color: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(tags_text(&fx.db, &asset_id).await.as_deref(), Some("晚餐"));

        detach_tag(&fx.db, &asset_id, &tag.id).await.unwrap();
        assert_eq!(tags_text(&fx.db, &asset_id).await.as_deref(), Some(""));

        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();
        delete_tag(&fx.db, &tag.id).await.unwrap();
        assert_eq!(
            tags_text(&fx.db, &asset_id).await.as_deref(),
            Some(""),
            "删标签后索引里不能残留旧名字"
        );
    }

    #[tokio::test]
    async fn soft_deleted_asset_cannot_be_tagged() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "e.png").await;
        sqlx::query("UPDATE assets SET deleted_at = ? WHERE id = ?")
            .bind(now_rfc3339())
            .bind(&asset_id)
            .execute(fx.db.pool())
            .await
            .unwrap();

        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();
        let result = attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id)).await;
        assert!(matches!(result, Err(ApiError::AssetNotFound)));
        let _ = fx.dir;
    }

    #[tokio::test]
    async fn list_tags_reports_active_asset_count() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png").await;
        let b = insert_asset(&fx.db, "b.png").await;
        let food = create_tag(&fx.db, create("美食", None)).await.unwrap();
        create_tag(&fx.db, create("风景", None)).await.unwrap();
        attach_tags(&fx.db, &a, std::slice::from_ref(&food.id))
            .await
            .unwrap();
        attach_tags(&fx.db, &b, std::slice::from_ref(&food.id))
            .await
            .unwrap();

        let tags = list_tags(&fx.db).await.unwrap();
        let food_row = tags.iter().find(|tag| tag.name == "美食").unwrap();
        let scenery = tags.iter().find(|tag| tag.name == "风景").unwrap();
        assert_eq!(food_row.asset_count, 2);
        assert_eq!(scenery.asset_count, 0);
    }

    #[tokio::test]
    async fn clear_associations_keeps_tag() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, "a.png").await;
        let tag = create_tag(&fx.db, create("美食", None)).await.unwrap();
        attach_tags(&fx.db, &asset_id, std::slice::from_ref(&tag.id))
            .await
            .unwrap();

        let response = clear_tag_associations(&fx.db, &tag.id).await.unwrap();
        assert_eq!(response.cleared, 1);
        assert!(list_asset_tags(&fx.db, &asset_id).await.unwrap().is_empty());
        assert_eq!(list_tags(&fx.db).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn merge_moves_associations_and_deletes_sources() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png").await;
        let b = insert_asset(&fx.db, "b.png").await;
        let food = create_tag(&fx.db, create("美食", None)).await.unwrap();
        let dinner = create_tag(&fx.db, create("晚餐", None)).await.unwrap();
        let target = create_tag(&fx.db, create("菜品", None)).await.unwrap();

        attach_tags(&fx.db, &a, std::slice::from_ref(&food.id))
            .await
            .unwrap();
        attach_tags(&fx.db, &b, &[dinner.id.clone(), target.id.clone()])
            .await
            .unwrap();

        let response = merge_tags(
            &fx.db,
            MergeTagsRequest {
                source_ids: vec![food.id.clone(), dinner.id.clone()],
                target_id: target.id.clone(),
            },
        )
        .await
        .unwrap();

        assert_eq!(response.deleted_sources, 2);
        assert_eq!(response.moved, 1, "b 已有 target，dinner→target 跳过；只新增 a");
        let tags = list_tags(&fx.db).await.unwrap();
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].name, "菜品");
        assert_eq!(tags[0].asset_count, 2);

        let a_tags = list_asset_tags(&fx.db, &a).await.unwrap();
        assert_eq!(a_tags.len(), 1);
        assert_eq!(a_tags[0].id, target.id);
    }
}
