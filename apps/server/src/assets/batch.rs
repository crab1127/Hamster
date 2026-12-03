//! 批量操作：打标 / 移标 / 改状态 / 软删。
//!
//! 三条硬约束：
//! 1. **单事务**：一批要么全成要么全不动，`affected` 只统计真正变更的行；
//! 2. **上限 500**：前端“全选”可能上万条，一次事务会长时间锁库；
//! 3. **提交后再 reindex**：FTS 写入也走同一个连接池，放事务里会和写锁打架。
//!
//! `affected` 的口径：打标/移标按 `asset_tags` 关系行数计（幂等操作重复调用得 0），
//! 改状态/软删按素材数计。`skipped` 是请求里不存在或已软删的素材数。

use std::collections::HashSet;

use hdm_api_contract::{BatchAction, BatchRequest, BatchResponse};
use sqlx::{QueryBuilder, Sqlite, SqlitePool};

use crate::{db::Db, error::ApiError, utils::now_rfc3339};

use super::{db, search};

/// 单次最多处理多少条素材。
pub const MAX_BATCH_ASSETS: usize = 500;

/// 校验通过后的执行计划。校验只在这里做一次，写路径不再重复判断。
enum Plan {
    Tag {
        action: BatchAction,
        asset_ids: Vec<String>,
        tag_ids: Vec<String>,
    },
    Delete {
        asset_ids: Vec<String>,
        delete_file: bool,
    },
    Update {
        asset_ids: Vec<String>,
        usage_status: Option<i32>,
        /// 外层 `None` = 不改；`Some(None)` = 清空；`Some(Some(v))` = 写入。
        platform: Option<Option<String>>,
    },
}

impl Plan {
    fn from_request(request: BatchRequest) -> Result<Self, ApiError> {
        let asset_ids = dedupe(request.asset_ids);
        if asset_ids.is_empty() {
            tracing::warn!("批量操作缺少 asset_ids");
            return Err(ApiError::InvalidFilter);
        }
        if asset_ids.len() > MAX_BATCH_ASSETS {
            tracing::warn!(
                count = asset_ids.len(),
                max = MAX_BATCH_ASSETS,
                "批量操作超出上限"
            );
            return Err(ApiError::InvalidFilter);
        }

        match request.action {
            BatchAction::AddTags | BatchAction::RemoveTags => {
                let tag_ids = dedupe(request.tag_ids.unwrap_or_default());
                if tag_ids.is_empty() {
                    tracing::warn!("批量打标/移标缺少 tag_ids");
                    return Err(ApiError::InvalidFilter);
                }
                Ok(Self::Tag {
                    action: request.action,
                    asset_ids,
                    tag_ids,
                })
            }
            BatchAction::Delete => Ok(Self::Delete {
                asset_ids,
                delete_file: request.delete_file.unwrap_or(false),
            }),
            BatchAction::Update => {
                let usage_status = match request.usage_status {
                    Some(status) => Some(db::normalize_usage_status(status)?),
                    None => None,
                };
                let platform = match request.platform_source.as_deref() {
                    None => None,
                    Some(raw) => Some(db::normalize_platform_source(raw)?),
                };
                if usage_status.is_none() && platform.is_none() {
                    tracing::warn!("批量 update 没有任何可改字段");
                    return Err(ApiError::InvalidFilter);
                }
                Ok(Self::Update {
                    asset_ids,
                    usage_status,
                    platform,
                })
            }
        }
    }

    fn reindexes_fts(&self) -> bool {
        matches!(self, Self::Tag { .. })
    }
}

/// 去空白、去空串、保序去重。
fn dedupe(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    values
        .into_iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && seen.insert(value.clone()))
        .collect()
}

/// 写事务的产出。文件删除在事务外做，失败不影响库里的一致性。
struct Outcome {
    affected: i64,
    skipped: i64,
    thumbnail_paths: Vec<String>,
    source_paths: Vec<String>,
}

pub async fn execute_batch(db: &Db, request: BatchRequest) -> Result<BatchResponse, ApiError> {
    let plan = Plan::from_request(request)?;

    // 标签存在性必须在进写闭包之前查：闭包只能返回 anyhow::Error，带不出 404。
    // 这里到插入之间被并发删掉一个标签的概率，在这个单用户工具里可以忽略。
    if let Plan::Tag {
        action: BatchAction::AddTags,
        tag_ids,
        ..
    } = &plan
    {
        ensure_tags_exist(db, tag_ids).await?;
    }

    let reindex = plan.reindexes_fts();
    let outcome = db
        .write(move |pool| run_plan(pool, plan, reindex))
        .await
        .map_err(ApiError::Internal)?;

    db::remove_files(&outcome.thumbnail_paths).await;

    if !outcome.source_paths.is_empty() {
        let paths = outcome.source_paths;
        // 同步删文件可能卡在慢盘/网络盘上，不能占住 async worker。
        if let Err(error) = tokio::task::spawn_blocking(move || {
            for path in paths {
                db::delete_source_file(std::path::Path::new(&path));
            }
        })
        .await
        {
            tracing::warn!(%error, "批量删除源文件任务失败");
        }
    }

    Ok(BatchResponse {
        affected: outcome.affected,
        skipped: outcome.skipped,
    })
}

async fn run_plan(pool: SqlitePool, plan: Plan, reindex: bool) -> anyhow::Result<Outcome> {
    let asset_ids = match &plan {
        Plan::Tag { asset_ids, .. }
        | Plan::Delete { asset_ids, .. }
        | Plan::Update { asset_ids, .. } => asset_ids.clone(),
    };

    let mut transaction = pool.begin().await?;
    let existing = load_existing(&mut transaction, &asset_ids).await?;
    let skipped = asset_ids.len() as i64 - existing.len() as i64;

    let now = now_rfc3339();
    let mut outcome = Outcome {
        affected: 0,
        skipped,
        thumbnail_paths: Vec::new(),
        source_paths: Vec::new(),
    };

    match plan {
        Plan::Tag {
            action,
            tag_ids,
            asset_ids: _,
        } => {
            let existing_ids = ids_of(&existing);
            if !existing_ids.is_empty() {
                outcome.affected = if action == BatchAction::AddTags {
                    attach_tags(&mut transaction, &existing_ids, &tag_ids).await?
                } else {
                    detach_tags(&mut transaction, &existing_ids, &tag_ids).await?
                };
            }
        }
        Plan::Update {
            usage_status,
            platform,
            asset_ids: _,
        } => {
            let existing_ids = ids_of(&existing);
            if !existing_ids.is_empty() {
                outcome.affected = update_assets(
                    &mut transaction,
                    &existing_ids,
                    usage_status,
                    platform,
                    &now,
                )
                .await?;
            }
        }
        Plan::Delete {
            delete_file,
            asset_ids: _,
        } => {
            let existing_ids = ids_of(&existing);
            if !existing_ids.is_empty() {
                let (affected, thumbnails) =
                    soft_delete_assets(&mut transaction, &existing_ids, &now).await?;
                outcome.affected = affected;
                outcome.thumbnail_paths = thumbnails;
                if delete_file {
                    outcome.source_paths = existing.iter().map(|(_, path)| path.clone()).collect();
                }
            }
        }
    }

    transaction.commit().await?;

    // 提交后再重建索引：写 FTS 与写业务表走同一个池，放事务里会互相等锁。
    if reindex {
        let existing_ids = ids_of(&existing);
        search::reindex_assets_in(&pool, &existing_ids).await?;
    }

    Ok(outcome)
}

async fn load_existing(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    asset_ids: &[String],
) -> Result<Vec<(String, String)>, sqlx::Error> {
    let mut query =
        QueryBuilder::new("SELECT id, file_path FROM assets WHERE deleted_at IS NULL AND id IN ");
    push_in_list(&mut query, asset_ids);
    query
        .build_query_as::<(String, String)>()
        .fetch_all(&mut **transaction)
        .await
}

fn ids_of(existing: &[(String, String)]) -> Vec<String> {
    existing.iter().map(|(id, _)| id.clone()).collect()
}

/// `IN (?, ?, ...)`，值逐个 `bind`，不把 id 拼进字符串。
fn push_in_list(query: &mut QueryBuilder<'_, Sqlite>, values: &[String]) {
    query.push("(");
    let mut separated = query.separated(", ");
    for value in values {
        separated.push_bind(value.clone());
    }
    separated.push_unseparated(")");
}

async fn ensure_tags_exist(db: &Db, tag_ids: &[String]) -> Result<(), ApiError> {
    let mut query = QueryBuilder::new("SELECT COUNT(*) FROM tags WHERE id IN ");
    push_in_list(&mut query, tag_ids);
    let found: i64 = query
        .build_query_scalar()
        .fetch_one(db.pool())
        .await
        .map_err(|error| ApiError::Internal(error.into()))?;

    if found as usize != tag_ids.len() {
        tracing::warn!(expected = tag_ids.len(), found, "批量打标存在不存在的标签");
        return Err(ApiError::TagNotFound);
    }
    Ok(())
}

/// 一次 CROSS JOIN 批量插入，返回新增的关系行数（已存在的会被忽略）。
async fn attach_tags(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    asset_ids: &[String],
    tag_ids: &[String],
) -> Result<i64, sqlx::Error> {
    let mut query = QueryBuilder::new(
        "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id)
         SELECT a.id, t.id FROM assets a CROSS JOIN tags t
         WHERE a.deleted_at IS NULL AND a.id IN ",
    );
    push_in_list(&mut query, asset_ids);
    query.push(" AND t.id IN ");
    push_in_list(&mut query, tag_ids);

    let result = query.build().execute(&mut **transaction).await?;
    Ok(result.rows_affected() as i64)
}

async fn detach_tags(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    asset_ids: &[String],
    tag_ids: &[String],
) -> Result<i64, sqlx::Error> {
    let mut query = QueryBuilder::new("DELETE FROM asset_tags WHERE asset_id IN ");
    push_in_list(&mut query, asset_ids);
    query.push(" AND tag_id IN ");
    push_in_list(&mut query, tag_ids);

    let result = query.build().execute(&mut **transaction).await?;
    Ok(result.rows_affected() as i64)
}

async fn update_assets(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    asset_ids: &[String],
    usage_status: Option<i32>,
    platform: Option<Option<String>>,
    now: &str,
) -> Result<i64, sqlx::Error> {
    let mut query = QueryBuilder::new("UPDATE assets SET updated_at = ");
    query.push_bind(now.to_string());

    if let Some(status) = usage_status {
        query.push(", usage_status = ");
        query.push_bind(status);
    }
    match platform {
        Some(Some(value)) => {
            query.push(", platform_source = ");
            query.push_bind(value);
        }
        Some(None) => {
            query.push(", platform_source = NULL");
        }
        None => {}
    }

    query.push(" WHERE deleted_at IS NULL AND id IN ");
    push_in_list(&mut query, asset_ids);

    let result = query.build().execute(&mut **transaction).await?;
    Ok(result.rows_affected() as i64)
}

/// 软删：状态 + 摘 FTS + 撤任务 + 收缩略图路径，全部在同一事务里。
///
/// 返回软删的行数与待删除的缩略图路径；文件删除由调用方在事务提交后做。
async fn soft_delete_assets(
    transaction: &mut sqlx::Transaction<'_, Sqlite>,
    asset_ids: &[String],
    now: &str,
) -> Result<(i64, Vec<String>), sqlx::Error> {
    let mut query = QueryBuilder::new("UPDATE assets SET deleted_at = ");
    query.push_bind(now.to_string());
    query.push(", updated_at = ");
    query.push_bind(now.to_string());
    query.push(" WHERE deleted_at IS NULL AND id IN ");
    push_in_list(&mut query, asset_ids);
    let affected = query
        .build()
        .execute(&mut **transaction)
        .await?
        .rows_affected() as i64;

    // 软删必须摘 FTS 行，否则 MATCH 命中后 JOIN 落空。
    let mut query = QueryBuilder::new("DELETE FROM assets_fts WHERE asset_id IN ");
    push_in_list(&mut query, asset_ids);
    query.build().execute(&mut **transaction).await?;

    let mut query = QueryBuilder::new(
        "DELETE FROM analysis_jobs WHERE state IN ('pending', 'running') AND asset_id IN ",
    );
    push_in_list(&mut query, asset_ids);
    query.build().execute(&mut **transaction).await?;

    let mut query = QueryBuilder::new("SELECT file_path FROM thumbnails WHERE asset_id IN ");
    push_in_list(&mut query, asset_ids);
    let paths: Vec<(String,)> = query
        .build_query_as::<(String,)>()
        .fetch_all(&mut **transaction)
        .await?;

    let mut query = QueryBuilder::new("DELETE FROM thumbnails WHERE asset_id IN ");
    push_in_list(&mut query, asset_ids);
    query.build().execute(&mut **transaction).await?;

    Ok((affected, paths.into_iter().map(|(path,)| path).collect()))
}

#[cfg(test)]
mod tests {
    use hdm_api_contract::SearchRequest;
    use uuid::Uuid;

    use super::*;
    use crate::assets::search::execute_search;

    struct Fixture {
        db: Db,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("batch.db")).await.unwrap();
        Fixture { db, _dir: dir }
    }

    async fn insert_asset(db: &Db, name: &str, extension: &str) -> String {
        let id = Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, ?, ?, ?, 100, 0, ?, ?)",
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
        search::reindex_asset(db, &id).await.unwrap();
        id
    }

    async fn insert_tag(db: &Db, name: &str) -> String {
        let id = Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, '#666666', ?)")
            .bind(&id)
            .bind(name)
            .bind(now_rfc3339())
            .execute(db.pool())
            .await
            .unwrap();
        id
    }

    fn request(json: &str) -> BatchRequest {
        serde_json::from_str(json).unwrap()
    }

    async fn tag_total(db: &Db, name: &str) -> i64 {
        execute_search(
            db,
            SearchRequest {
                tags: Some(vec![name.to_string()]),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .total
    }

    async fn relation_count(db: &Db) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM asset_tags")
            .fetch_one(db.pool())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn add_tags_attaches_everything_and_reindexes() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;
        let b = insert_asset(&fx.db, "b.png", "png").await;
        let tag = insert_tag(&fx.db, "批量测试").await;

        let response = execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"add_tags","asset_ids":["{a}","{b}"],"tag_ids":["{tag}"]}}"#
            )),
        )
        .await
        .unwrap();

        assert_eq!((response.affected, response.skipped), (2, 0));
        assert_eq!(relation_count(&fx.db).await, 2);
        assert_eq!(
            tag_total(&fx.db, "批量测试").await,
            2,
            "批量打标后必须能按标签搜到（reindex 生效）"
        );
    }

    #[tokio::test]
    async fn add_tags_is_idempotent() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;
        let tag = insert_tag(&fx.db, "幂等").await;
        let body = format!(r#"{{"action":"add_tags","asset_ids":["{a}"],"tag_ids":["{tag}"]}}"#);

        let first = execute_batch(&fx.db, request(&body)).await.unwrap();
        let second = execute_batch(&fx.db, request(&body)).await.unwrap();

        assert_eq!(first.affected, 1);
        assert_eq!(second.affected, 0, "重复打标不该算新增");
        assert_eq!(relation_count(&fx.db).await, 1);
    }

    #[tokio::test]
    async fn missing_tag_is_404_and_writes_nothing() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;
        let missing = Uuid::now_v7().to_string();

        let error = execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"add_tags","asset_ids":["{a}"],"tag_ids":["{missing}"]}}"#
            )),
        )
        .await
        .unwrap_err();

        assert!(matches!(error, ApiError::TagNotFound));
        assert_eq!(relation_count(&fx.db).await, 0, "整单失败不能留下半截关系");
    }

    #[tokio::test]
    async fn remove_tags_detaches_and_reindexes() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;
        let tag = insert_tag(&fx.db, "待移除").await;
        execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"add_tags","asset_ids":["{a}"],"tag_ids":["{tag}"]}}"#
            )),
        )
        .await
        .unwrap();

        let response = execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"remove_tags","asset_ids":["{a}"],"tag_ids":["{tag}"]}}"#
            )),
        )
        .await
        .unwrap();

        assert_eq!(response.affected, 1);
        assert_eq!(relation_count(&fx.db).await, 0);
        assert_eq!(tag_total(&fx.db, "待移除").await, 0, "移标后索引要同步");
    }

    #[tokio::test]
    async fn update_writes_trimmed_platform_and_status() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;

        let response = execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"update","asset_ids":["{a}"],"usage_status":1,"platform_source":"  小红书 "}}"#
            )),
        )
        .await
        .unwrap();
        assert_eq!(response.affected, 1);

        let row: (i32, Option<String>) =
            sqlx::query_as("SELECT usage_status, platform_source FROM assets WHERE id = ?")
                .bind(&a)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(row, (1, Some("小红书".to_string())));

        // 空串 = 清空
        execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"update","asset_ids":["{a}"],"platform_source":"   "}}"#
            )),
        )
        .await
        .unwrap();
        let platform: Option<String> =
            sqlx::query_scalar("SELECT platform_source FROM assets WHERE id = ?")
                .bind(&a)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert!(platform.is_none());
    }

    #[tokio::test]
    async fn delete_counts_skipped_and_is_idempotent() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;
        let b = insert_asset(&fx.db, "b.png", "png").await;
        let ghost = Uuid::now_v7().to_string();

        let response = execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"delete","asset_ids":["{a}","{b}","{ghost}"],"delete_file":false}}"#
            )),
        )
        .await
        .unwrap();
        assert_eq!((response.affected, response.skipped), (2, 1));

        // 再删一次：全部已软删，全部计入 skipped。
        let response = execute_batch(
            &fx.db,
            request(&format!(
                r#"{{"action":"delete","asset_ids":["{a}","{b}","{ghost}"],"delete_file":false}}"#
            )),
        )
        .await
        .unwrap();
        assert_eq!((response.affected, response.skipped), (0, 3));

        let visible: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL")
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(visible, 0);

        let fts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM assets_fts")
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(fts, 0, "软删必须摘掉 FTS 行");
    }

    #[tokio::test]
    async fn invalid_requests_are_rejected() {
        let fx = fixture().await;
        let a = insert_asset(&fx.db, "a.png", "png").await;
        let tag = insert_tag(&fx.db, "t").await;

        // 空 asset_ids
        assert!(matches!(
            execute_batch(&fx.db, request(r#"{"action":"delete","asset_ids":[]}"#)).await,
            Err(ApiError::InvalidFilter)
        ));

        // 超过 500 条
        let too_many = (0..=MAX_BATCH_ASSETS)
            .map(|_| format!("\"{}\"", Uuid::now_v7()))
            .collect::<Vec<_>>()
            .join(",");
        assert!(matches!(
            execute_batch(
                &fx.db,
                request(&format!(
                    r#"{{"action":"delete","asset_ids":[{too_many}]}}"#
                ))
            )
            .await,
            Err(ApiError::InvalidFilter)
        ));

        // 打标缺 tag_ids
        assert!(matches!(
            execute_batch(
                &fx.db,
                request(&format!(r#"{{"action":"add_tags","asset_ids":["{a}"]}}"#))
            )
            .await,
            Err(ApiError::InvalidFilter)
        ));

        // update 没有任何字段
        assert!(matches!(
            execute_batch(
                &fx.db,
                request(&format!(r#"{{"action":"update","asset_ids":["{a}"]}}"#))
            )
            .await,
            Err(ApiError::InvalidFilter)
        ));

        // usage_status 越界
        assert!(matches!(
            execute_batch(
                &fx.db,
                request(&format!(
                    r#"{{"action":"update","asset_ids":["{a}"],"usage_status":9}}"#
                ))
            )
            .await,
            Err(ApiError::InvalidFilter)
        ));

        // 未知 action 在反序列化阶段就该失败
        assert!(
            serde_json::from_str::<BatchRequest>(r#"{"action":"explode","asset_ids":["x"]}"#)
                .is_err()
        );

        let _ = tag;
    }
}
