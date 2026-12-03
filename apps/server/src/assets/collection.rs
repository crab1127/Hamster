//! 智能集合：保存一套筛选条件，读取时实时求值。
//!
//! 集合**不存结果**，只存 `FilterCondition`。因此新建素材、打标签、软删之后集合内容
//! 自动跟着变，不需要任何“重建集合”的动作。
//!
//! `filter_json` 一律存**规范化后的 JSON**（反序列化再序列化一次）：库里不会残留
//! 前端的格式细节（键顺序、多余空白、`null` 字段拼法），便于后续比对与迁移。

use hdm_api_contract::{
    AssetListResponse, CollectionDTO, CreateCollectionRequest, FilterCondition, SearchRequest,
    SortField, SortOrder, UpdateCollectionRequest,
};
use uuid::Uuid;

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

use super::{
    models::CollectionRow,
    search::{execute_search, SearchFilter},
};

/// 校验筛选条件：与 `/api/search` 用同一套规则，条件写错在**创建时**就报 400。
fn validate_filter(filter: &FilterCondition) -> Result<(), ApiError> {
    SearchFilter::from_request(SearchRequest::from(filter.clone())).map(|_| ())
}

fn normalize_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() {
        tracing::warn!("集合名不能为空");
        return Err(ApiError::InvalidFilter);
    }
    Ok(name.to_string())
}

fn to_dto(row: CollectionRow) -> Result<CollectionDTO, ApiError> {
    let filter: FilterCondition = serde_json::from_str(&row.filter_json).map_err(|error| {
        ApiError::Internal(anyhow::anyhow!(
            "集合 {} 的 filter_json 损坏: {error}",
            row.id
        ))
    })?;

    Ok(CollectionDTO {
        id: row.id,
        name: row.name,
        filter,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

const COLLECTION_COLUMNS: &str = "id, name, filter_json, created_at, updated_at";

pub async fn list_collections(db: &Db) -> anyhow::Result<Vec<CollectionDTO>> {
    let rows = sqlx::query_as::<_, CollectionRow>(&format!(
        "SELECT {COLLECTION_COLUMNS} FROM smart_collections ORDER BY created_at DESC, id"
    ))
    .fetch_all(db.pool())
    .await?;

    rows.into_iter()
        .map(to_dto)
        .collect::<Result<Vec<_>, ApiError>>()
        .map_err(anyhow::Error::from)
}

pub async fn get_collection(db: &Db, id: &str) -> Result<CollectionDTO, ApiError> {
    let row = sqlx::query_as::<_, CollectionRow>(&format!(
        "SELECT {COLLECTION_COLUMNS} FROM smart_collections WHERE id = ?"
    ))
    .bind(id)
    .fetch_optional(db.pool())
    .await
    .map_err(anyhow::Error::from)?
    .ok_or(ApiError::CollectionNotFound)?;

    to_dto(row)
}

pub async fn create_collection(
    db: &Db,
    request: CreateCollectionRequest,
) -> Result<CollectionDTO, ApiError> {
    let name = normalize_name(&request.name)?;
    validate_filter(&request.filter)?;

    let filter_json = serde_json::to_string(&request.filter)
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("序列化筛选条件失败: {error}")))?;

    let id = Uuid::now_v7().to_string();
    let now = now_rfc3339();

    let insert_id = id.clone();
    let insert_name = name.clone();
    let insert_filter = filter_json.clone();
    let insert_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query(
            "INSERT INTO smart_collections (id, name, filter_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&insert_id)
        .bind(&insert_name)
        .bind(&insert_filter)
        .bind(&insert_now)
        .bind(&insert_now)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

    Ok(CollectionDTO {
        id,
        name,
        filter: request.filter,
        created_at: now.clone(),
        updated_at: now,
    })
}

pub async fn update_collection(
    db: &Db,
    id: &str,
    request: UpdateCollectionRequest,
) -> Result<CollectionDTO, ApiError> {
    if request.name.is_none() && request.filter.is_none() {
        return Err(ApiError::InvalidFilter);
    }

    let current = get_collection(db, id).await?;

    let name = match request.name.as_deref() {
        Some(raw) => Some(normalize_name(raw)?),
        None => None,
    };
    if let Some(filter) = &request.filter {
        validate_filter(filter)?;
    }

    let next_name = name.unwrap_or(current.name);
    let next_filter = request.filter.unwrap_or(current.filter);
    let filter_json = serde_json::to_string(&next_filter)
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("序列化筛选条件失败: {error}")))?;

    let now = now_rfc3339();
    let update_id = id.to_string();
    let bind_name = next_name.clone();
    let bind_filter = filter_json;
    let bind_now = now.clone();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE smart_collections SET name = ?, filter_json = ?, updated_at = ? WHERE id = ?",
        )
        .bind(&bind_name)
        .bind(&bind_filter)
        .bind(&bind_now)
        .bind(&update_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await?;

    Ok(CollectionDTO {
        id: id.to_string(),
        name: next_name,
        filter: next_filter,
        created_at: current.created_at,
        updated_at: now,
    })
}

/// 删除是幂等的：不存在也返回成功（204）。
pub async fn delete_collection(db: &Db, id: &str) -> Result<(), ApiError> {
    let id = id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM smart_collections WHERE id = ?")
            .bind(&id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await?;
    Ok(())
}

/// 实时求值：`FilterCondition → SearchRequest → execute_search`。
pub async fn evaluate_collection(
    db: &Db,
    id: &str,
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<SortField>,
    order: Option<SortOrder>,
) -> Result<AssetListResponse, ApiError> {
    let collection = get_collection(db, id).await?;

    let mut request = SearchRequest::from(collection.filter);
    request.page = page;
    request.page_size = page_size;
    request.sort = sort;
    request.order = order;

    execute_search(db, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::now_rfc3339;

    struct Fixture {
        db: Db,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("collections.db"))
            .await
            .unwrap();
        Fixture { db, _dir: dir }
    }

    async fn insert_asset(db: &Db, name: &str, extension: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, 0, ?, ?)",
        )
        .bind(&id)
        .bind(format!("C:/media/{name}"))
        .bind(name)
        .bind(extension)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    fn create(name: &str, filter: FilterCondition) -> CreateCollectionRequest {
        CreateCollectionRequest {
            name: name.to_string(),
            filter,
        }
    }

    #[tokio::test]
    async fn crud_roundtrip() {
        let fx = fixture().await;

        let created = create_collection(
            &fx.db,
            create(
                "  所有 PNG ",
                FilterCondition {
                    extensions: Some(vec!["png".to_string()]),
                    ..Default::default()
                },
            ),
        )
        .await
        .unwrap();
        assert_eq!(created.name, "所有 PNG");

        let listed = list_collections(&fx.db).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(
            listed[0].filter.extensions.as_deref(),
            Some(&["png".to_string()][..])
        );

        let updated = update_collection(
            &fx.db,
            &created.id,
            UpdateCollectionRequest {
                name: Some("只看 PNG".to_string()),
                filter: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.name, "只看 PNG");
        assert_eq!(updated.created_at, created.created_at);
        assert_ne!(updated.updated_at, created.updated_at);

        delete_collection(&fx.db, &created.id).await.unwrap();
        delete_collection(&fx.db, &created.id).await.unwrap(); // 幂等
        assert!(list_collections(&fx.db).await.unwrap().is_empty());
        assert!(matches!(
            get_collection(&fx.db, &created.id).await,
            Err(ApiError::CollectionNotFound)
        ));
    }

    #[tokio::test]
    async fn invalid_filter_and_name_are_rejected() {
        let fx = fixture().await;

        assert!(matches!(
            create_collection(&fx.db, create("  ", FilterCondition::default())).await,
            Err(ApiError::InvalidFilter)
        ));

        assert!(matches!(
            create_collection(
                &fx.db,
                create(
                    "坏条件",
                    FilterCondition {
                        min_width: Some(100),
                        max_width: Some(10),
                        ..Default::default()
                    }
                )
            )
            .await,
            Err(ApiError::InvalidFilter)
        ));

        assert!(list_collections(&fx.db).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn empty_filter_returns_everything_and_stays_live() {
        let fx = fixture().await;
        insert_asset(&fx.db, "a.png", "png").await;

        let collection = create_collection(&fx.db, create("全部", FilterCondition::default()))
            .await
            .unwrap();

        let page = evaluate_collection(&fx.db, &collection.id, None, None, None, None)
            .await
            .unwrap();
        assert_eq!(page.total, 1);

        // 新素材入库后集合自动变多，无需重建。
        insert_asset(&fx.db, "b.mp4", "mp4").await;
        let page = evaluate_collection(&fx.db, &collection.id, None, None, None, None)
            .await
            .unwrap();
        assert_eq!(page.total, 2);

        let png_only = create_collection(
            &fx.db,
            create(
                "只看 PNG",
                FilterCondition {
                    extensions: Some(vec!["png".to_string()]),
                    ..Default::default()
                },
            ),
        )
        .await
        .unwrap();
        let page = evaluate_collection(&fx.db, &png_only.id, None, None, None, None)
            .await
            .unwrap();
        assert_eq!(page.total, 1);
    }

    #[tokio::test]
    async fn empty_patch_and_missing_collection() {
        let fx = fixture().await;
        let collection = create_collection(&fx.db, create("x", FilterCondition::default()))
            .await
            .unwrap();

        assert!(matches!(
            update_collection(
                &fx.db,
                &collection.id,
                UpdateCollectionRequest {
                    name: None,
                    filter: None,
                }
            )
            .await,
            Err(ApiError::InvalidFilter)
        ));

        assert!(matches!(
            update_collection(
                &fx.db,
                "no-such-id",
                UpdateCollectionRequest {
                    name: Some("y".to_string()),
                    filter: None,
                }
            )
            .await,
            Err(ApiError::CollectionNotFound)
        ));

        assert!(matches!(
            evaluate_collection(&fx.db, "no-such-id", None, None, None, None).await,
            Err(ApiError::CollectionNotFound)
        ));
    }

    #[test]
    fn filter_json_is_normalized() {
        let filter = FilterCondition {
            query: Some("美食".to_string()),
            extensions: Some(vec!["PNG".to_string()]),
            ..Default::default()
        };
        let json = serde_json::to_string(&filter).unwrap();
        let roundtrip: FilterCondition = serde_json::from_str(&json).unwrap();

        assert_eq!(roundtrip.query.as_deref(), Some("美食"));
        // 未设置的字段不写进 JSON，避免 `<null>` 之类的历史包袱。
        assert!(!json.contains("min_width"), "{json}");
    }
}
