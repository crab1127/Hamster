//! 描述文本向量服务（bge-small-zh-v1.5，迭代 16 / D-059）。
//!
//! 与 CLIP 共用 `asset_embeddings` 表，靠 `model_id` 天然隔离；懒加载会话，
//! 启用/切换模型后调 [`TextEmbedService::invalidate`] 丢掉旧会话。

use std::sync::Arc;

use model_runtime::{ModelError, ModelManager, ModelRole, TextEncoder};
use parking_lot::Mutex;

use crate::{db::Db, utils::now_rfc3339};

use super::analysis::enqueue_job;

pub const JOB_EMBED_TEXT: &str = "embed_text";
/// 编码期间描述又变了：任务按成功结束，由调度层补一次新任务。
pub const STALE_DESCRIPTION: &str = "description_changed";
/// 与 `embed` 同优先级：都排在缩略图 / 哈希之后。
pub const EMBED_TEXT_PRIORITY: i32 = 4;

pub struct TextEmbedService {
    models: Arc<ModelManager>,
    inner: Mutex<Option<TextEncoder>>,
}

impl TextEmbedService {
    pub fn new(models: Arc<ModelManager>) -> Self {
        Self {
            models,
            inner: Mutex::new(None),
        }
    }

    pub fn models(&self) -> &Arc<ModelManager> {
        &self.models
    }

    /// 当前启用的 embedding_text model_id。
    pub fn enabled_model_id(&self) -> anyhow::Result<Option<String>> {
        let prefs = self.models.preferences()?;
        Ok(prefs
            .enabled
            .get(ModelRole::EmbeddingText.as_str())
            .cloned())
    }

    pub fn is_enabled(&self) -> bool {
        matches!(self.enabled_model_id(), Ok(Some(_)))
    }

    fn with_encoder<R>(
        &self,
        f: impl FnOnce(&mut TextEncoder) -> Result<R, ModelError>,
    ) -> Result<R, ModelError> {
        let mut guard = self.inner.lock();
        if guard.is_none() {
            *guard = Some(TextEncoder::load_enabled(&self.models)?);
        }
        f(guard.as_mut().expect("encoder just loaded"))
    }

    /// 模型切换后丢掉旧会话。
    pub fn invalidate(&self) {
        *self.inner.lock() = None;
    }

    /// 素材描述（passage）向量。
    pub fn encode_passage(&self, text: &str) -> Result<Vec<f32>, ModelError> {
        self.with_encoder(|enc| enc.encode_passage(text))
    }

    /// 搜索词（query）向量，自动加 BGE 检索指令前缀。
    pub fn encode_query(&self, text: &str) -> Result<Vec<f32>, ModelError> {
        self.with_encoder(|enc| enc.encode_query(text))
    }

    pub fn model_id_loaded(&self) -> Result<String, ModelError> {
        self.with_encoder(|enc| Ok(enc.model_id().to_string()))
    }
}

/// 描述变更后维护队列：非空入队，空则删向量 + 撤回未完成任务。
///
/// 只在已启用文本模型时动作；没启用时既不该建向量，也不该留队列噪音。
pub async fn sync_after_description_change(
    library: &Db,
    global: &Db,
    library_id: &str,
    asset_id: &str,
    description: Option<&str>,
) {
    let empty = description.is_none_or(|text| text.trim().is_empty());
    if empty {
        if let Err(error) = delete_embeddings_for_asset(library, asset_id).await {
            tracing::warn!(asset_id, %error, "清空描述后删除文本向量失败");
        }
        if let Err(error) = cancel_pending_jobs(global, library_id, asset_id, JOB_EMBED_TEXT).await
        {
            tracing::warn!(asset_id, %error, "清空描述后撤回 embed_text 任务失败");
        }
        return;
    }

    if let Err(error) = enqueue_job(
        global,
        library_id,
        asset_id,
        JOB_EMBED_TEXT,
        EMBED_TEXT_PRIORITY,
    )
    .await
    {
        tracing::warn!(asset_id, %error, "描述变更后入队 embed_text 失败");
    }
}

/// 编码期间描述变了：仅当描述仍非空时补一次任务。
///
/// 描述已被清空时 `sync_after_description_change` 删过向量也撤过任务，这里再补就是纯噪音。
pub async fn reenqueue_if_described(
    library: &Db,
    global: &Db,
    library_id: &str,
    asset_id: &str,
) -> bool {
    let described: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM assets
         WHERE id = ? AND deleted_at IS NULL
           AND description IS NOT NULL AND TRIM(description) <> ''",
    )
    .bind(asset_id)
    .fetch_optional(library.pool())
    .await
    .ok()
    .flatten();
    if described.is_none() {
        return false;
    }

    match enqueue_job(
        global,
        library_id,
        asset_id,
        JOB_EMBED_TEXT,
        EMBED_TEXT_PRIORITY,
    )
    .await
    {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(asset_id, %error, "描述变更后补入队 embed_text 失败");
            false
        }
    }
}

/// 删掉某素材在**所有**模型下的向量：描述已清空，任何模型的旧向量都是脏的。
pub async fn delete_embeddings_for_asset(db: &Db, asset_id: &str) -> anyhow::Result<()> {
    let asset_id = asset_id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM asset_embeddings WHERE asset_id = ?")
            .bind(&asset_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

/// 撤回某素材指定类型的排队任务。
///
/// **只删 `pending`**：正在跑的这次由任务自己复查描述兜底（见 [`STALE_DESCRIPTION`]），
/// 连行一起删会让「编码期间改描述」失去证据，也会让 `mark_done` 落空。
pub async fn cancel_pending_jobs(
    global: &Db,
    library_id: &str,
    asset_id: &str,
    job_type: &str,
) -> anyhow::Result<u64> {
    let library_id = library_id.to_string();
    let asset_id = asset_id.to_string();
    let job_type = job_type.to_string();
    global
        .write(move |pool| async move {
            let result = sqlx::query(
                "DELETE FROM analysis_jobs
                 WHERE library_id = ? AND asset_id = ? AND job_type = ? AND state = 'pending'",
            )
            .bind(&library_id)
            .bind(&asset_id)
            .bind(&job_type)
            .execute(&pool)
            .await?;
            Ok(result.rows_affected())
        })
        .await
}

/// 存量回填：描述非空、尚无该模型向量、且没有 embed_text 任务行。
///
/// 与 CLIP 回填同一套「已有任务行就不再入队」的约束，避免坏数据每次启动反复失败。
pub async fn enqueue_text_backfill(
    library: &Db,
    global: &Db,
    library_id: &str,
    model_id: &str,
    limit: i64,
) -> anyhow::Result<u64> {
    if limit <= 0 || model_id.is_empty() {
        return Ok(0);
    }

    let candidates: Vec<(String,)> = sqlx::query_as(
        "SELECT a.id FROM assets a
         WHERE a.deleted_at IS NULL
           AND a.description IS NOT NULL
           AND TRIM(a.description) <> ''
           AND NOT EXISTS (
               SELECT 1 FROM asset_embeddings e
               WHERE e.asset_id = a.id AND e.model_id = ?
           )
         ORDER BY a.created_at ASC
         LIMIT ?",
    )
    .bind(model_id)
    .bind(limit.saturating_mul(4).max(limit))
    .fetch_all(library.pool())
    .await?;
    if candidates.is_empty() {
        return Ok(0);
    }

    let mut rows = Vec::new();
    for (asset_id,) in candidates {
        let active: Option<(i64,)> = sqlx::query_as(
            "SELECT 1 FROM analysis_jobs
             WHERE library_id = ? AND asset_id = ? AND job_type = ?
               AND state IN ('pending', 'running')",
        )
        .bind(library_id)
        .bind(&asset_id)
        .bind(JOB_EMBED_TEXT)
        .fetch_optional(global.pool())
        .await?;
        if active.is_none() {
            rows.push(asset_id);
            if rows.len() as i64 >= limit {
                break;
            }
        }
    }
    if rows.is_empty() {
        return Ok(0);
    }

    let count = rows.len() as u64;
    let now = now_rfc3339();
    let library_id = library_id.to_string();
    global
        .write(move |pool| async move {
            for asset_id in rows {
                sqlx::query(
                    "INSERT OR IGNORE INTO analysis_jobs
                         (id, library_id, asset_id, job_type, state, priority, attempts, created_at)
                     VALUES (?, ?, ?, ?, 'pending', ?, 0, ?)",
                )
                .bind(uuid::Uuid::now_v7().to_string())
                .bind(&library_id)
                .bind(&asset_id)
                .bind(JOB_EMBED_TEXT)
                .bind(EMBED_TEXT_PRIORITY)
                .bind(&now)
                .execute(&pool)
                .await?;
            }
            Ok(())
        })
        .await?;

    tracing::info!(count, model_id, "存量描述已补入 embed_text 任务");
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        library: Db,
        global: Db,
        library_id: String,
    }

    async fn fixture() -> Fixture {
        let fx = crate::test_support::dual_db().await;
        // tempdir 出作用域会删库，这里把目录泄漏掉换取测试简单。
        std::mem::forget(fx.dir);
        Fixture {
            library: fx.library,
            global: fx.global,
            library_id: fx.library_id,
        }
    }

    async fn insert_asset(db: &Db, id: &str, description: Option<&str>) {
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, description, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'png', ?, 0, ?, ?)",
        )
        .bind(id)
        .bind(format!("C:/lib/{id}.png"))
        .bind(format!("{id}.png"))
        .bind(description)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
    }

    async fn queued(global: &Db) -> Vec<(String, String)> {
        sqlx::query_as("SELECT asset_id, job_type FROM analysis_jobs ORDER BY asset_id")
            .fetch_all(global.pool())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn backfill_only_targets_described_assets() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", Some("一个年轻女性的侧面照")).await;
        insert_asset(&fx.library, "b", None).await;
        insert_asset(&fx.library, "c", Some("   ")).await;

        let count = enqueue_text_backfill(&fx.library, &fx.global, &fx.library_id, "bge", 1000)
            .await
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            queued(&fx.global).await,
            vec![("a".to_string(), JOB_EMBED_TEXT.to_string())]
        );

        // 已有任务行：再跑一次不重复入队。
        assert_eq!(
            enqueue_text_backfill(&fx.library, &fx.global, &fx.library_id, "bge", 1000)
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn backfill_skips_assets_with_embedding() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", Some("夜景")).await;
        insert_asset(&fx.library, "b", Some("人像")).await;
        sqlx::query(
            "INSERT INTO asset_embeddings (asset_id, model_id, dim, embedding, updated_at)
             VALUES ('a', 'bge', 2, X'0000000000000040', '2026-01-01T00:00:00Z')",
        )
        .execute(fx.library.pool())
        .await
        .unwrap();

        let count = enqueue_text_backfill(&fx.library, &fx.global, &fx.library_id, "bge", 1000)
            .await
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            queued(&fx.global).await,
            vec![("b".to_string(), JOB_EMBED_TEXT.to_string())]
        );
    }

    #[tokio::test]
    async fn backfill_ignores_finished_skipped_job() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", Some("夜景")).await;
        // 启用模型前留下的 done 任务（含 skipped）不该挡住补向量。
        sqlx::query(
            "INSERT INTO analysis_jobs (id, library_id, asset_id, job_type, state, priority, attempts, result_json, created_at)
             VALUES ('j1', ?, 'a', ?, 'done', 4, 0, '{\"skipped\":\"description_changed\"}', '2026-01-01T00:00:00Z')",
        )
        .bind(&fx.library_id)
        .bind(JOB_EMBED_TEXT)
        .execute(fx.global.pool())
        .await
        .unwrap();

        assert_eq!(
            enqueue_text_backfill(&fx.library, &fx.global, &fx.library_id, "bge", 1000)
                .await
                .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn clearing_description_drops_vectors_and_jobs() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", Some("描述")).await;
        sqlx::query(
            "INSERT INTO asset_embeddings (asset_id, model_id, dim, embedding, updated_at)
             VALUES ('a', 'bge', 2, X'0000000000000040', '2026-01-01T00:00:00Z'),
                    ('a', 'clip', 2, X'0000000000000040', '2026-01-01T00:00:00Z')",
        )
        .execute(fx.library.pool())
        .await
        .unwrap();
        enqueue_job(
            &fx.global,
            &fx.library_id,
            "a",
            JOB_EMBED_TEXT,
            EMBED_TEXT_PRIORITY,
        )
        .await
        .unwrap();

        sync_after_description_change(&fx.library, &fx.global, &fx.library_id, "a", Some("  "))
            .await;

        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_embeddings")
            .fetch_one(fx.library.pool())
            .await
            .unwrap();
        assert_eq!(left, 0, "清空描述要删掉所有模型的向量");
        assert!(queued(&fx.global).await.is_empty(), "未完成任务要撤回");
    }

    #[tokio::test]
    async fn reenqueue_only_when_description_survives() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", Some("新的描述")).await;
        insert_asset(&fx.library, "b", Some("")).await;

        assert!(reenqueue_if_described(&fx.library, &fx.global, &fx.library_id, "a").await);
        assert!(
            !reenqueue_if_described(&fx.library, &fx.global, &fx.library_id, "b").await,
            "描述已空不该再补任务"
        );
        assert!(!reenqueue_if_described(&fx.library, &fx.global, &fx.library_id, "missing").await);

        assert_eq!(
            queued(&fx.global).await,
            vec![("a".to_string(), JOB_EMBED_TEXT.to_string())]
        );
    }

    #[tokio::test]
    async fn clearing_description_keeps_running_job() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", Some("描述")).await;
        sqlx::query(
            "INSERT INTO analysis_jobs (id, library_id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES ('running-job', ?, 'a', ?, 'running', 4, 0, '2026-01-01T00:00:00Z')",
        )
        .bind(&fx.library_id)
        .bind(JOB_EMBED_TEXT)
        .execute(fx.global.pool())
        .await
        .unwrap();

        sync_after_description_change(&fx.library, &fx.global, &fx.library_id, "a", Some("")).await;

        let states: Vec<(String,)> = sqlx::query_as("SELECT state FROM analysis_jobs")
            .fetch_all(fx.global.pool())
            .await
            .unwrap();
        assert_eq!(
            states.len(),
            1,
            "running 不能被撤回：它的行是执行中状态，删了会让 mark_done 落空"
        );
    }

    #[tokio::test]
    async fn writing_description_enqueues_job() {
        let fx = fixture().await;
        insert_asset(&fx.library, "a", None).await;

        sync_after_description_change(
            &fx.library,
            &fx.global,
            &fx.library_id,
            "a",
            Some("一张城市夜景"),
        )
        .await;

        assert_eq!(
            queued(&fx.global).await,
            vec![("a".to_string(), JOB_EMBED_TEXT.to_string())]
        );
    }
}
