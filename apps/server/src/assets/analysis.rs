//! 持久化分析任务队列 + worker。
//!
//! 队列就是 `analysis_jobs` 表：进程重启后未完成任务继续跑，不需要额外中间件。
//! 调度策略：
//! - `sem_total(16)` 限制在途任务总数，**先拿许可再取任务**，避免一次把 pending 全标 running；
//! - `sem_image(8)` / `sem_video(2)` / `sem_hash(4)` 按任务类型限并发，视频抽帧太吃 CPU；
//! - 失败重试把 `priority` 减 1，让同素材的其他任务先跑；达到 `max_attempts` 落 `failed`。

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use tokio::sync::{broadcast, Semaphore};

use crate::{db::Db, utils::now_rfc3339};

use super::{
    color,
    embed::{self, ClipService, EncodePathPending, JOB_EMBED},
    events::{AnalysisDonePayload, AnalysisFailedPayload, SseEvent},
    hash,
    models::JobRow,
    thumbnail,
};

pub const JOB_THUMBNAIL: &str = "thumbnail";
pub const JOB_HASH_FULL: &str = "hash_full";
pub const JOB_COLOR: &str = "color";

/// 入队。依赖 `idx_jobs_active_unique`（同素材同类型只允许一个活跃任务）。
pub async fn enqueue_job(
    db: &Db,
    asset_id: &str,
    job_type: &str,
    priority: i32,
) -> anyhow::Result<()> {
    let id = uuid::Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let asset_id = asset_id.to_string();
    let job_type = job_type.to_string();

    db.write(move |pool| async move {
        sqlx::query(
            "INSERT OR IGNORE INTO analysis_jobs
                 (id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES (?, ?, ?, 'pending', ?, 0, ?)",
        )
        .bind(&id)
        .bind(&asset_id)
        .bind(&job_type)
        .bind(priority)
        .bind(&now)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 进程重启后把残留的 `running` 收回去。
///
/// 被杀掉的那次执行也算一次尝试：否则一个稳定崩溃的任务会无限重启。
/// 返回处理的行数。
pub async fn recover_stale_jobs(db: &Db) -> anyhow::Result<u64> {
    let now = now_rfc3339();
    db.write(move |pool| async move {
        let result = sqlx::query(
            "UPDATE analysis_jobs
             SET attempts = attempts + 1,
                 state = CASE WHEN attempts + 1 >= max_attempts THEN 'failed' ELSE 'pending' END,
                 finished_at = CASE WHEN attempts + 1 >= max_attempts THEN ? ELSE NULL END,
                 started_at = NULL,
                 error_message = COALESCE(error_message, '进程重启，任务中断')
             WHERE state = 'running'",
        )
        .bind(&now)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected())
    })
    .await
}

/// 存量回填：给还没有主色的图片补 `color` 任务。
///
/// 两个刻意的约束：
/// - 单次最多 `limit` 条，避免旧库首次启动时一次塞几万条把队列压死；
/// - 已经有 `color` 任务行（包括失败的）的素材不再入队，否则坏图会在每次启动时重复失败。
pub async fn enqueue_color_backfill(db: &Db, limit: i64) -> anyhow::Result<u64> {
    if limit <= 0 {
        return Ok(0);
    }

    let sql = format!(
        "SELECT a.id FROM assets a
         WHERE a.deleted_at IS NULL
           AND a.color_dominant IS NULL
           AND a.extension IN ({})
           AND NOT EXISTS (
               SELECT 1 FROM analysis_jobs j
               WHERE j.asset_id = a.id AND j.job_type = ?
           )
         ORDER BY a.created_at ASC
         LIMIT ?",
        color::extension_sql_list()
    );

    let rows: Vec<(String,)> = sqlx::query_as(&sql)
        .bind(JOB_COLOR)
        .bind(limit)
        .fetch_all(db.pool())
        .await?;
    if rows.is_empty() {
        return Ok(0);
    }

    let count = rows.len() as u64;
    let now = now_rfc3339();
    db.write(move |pool| async move {
        for (asset_id,) in rows {
            sqlx::query(
                "INSERT OR IGNORE INTO analysis_jobs
                     (id, asset_id, job_type, state, priority, attempts, created_at)
                 VALUES (?, ?, ?, 'pending', 3, 0, ?)",
            )
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&asset_id)
            .bind(JOB_COLOR)
            .bind(&now)
            .execute(&pool)
            .await?;
        }
        Ok(())
    })
    .await?;

    tracing::info!(count, "存量素材缺少主色，已补入颜色任务");
    Ok(count)
}

#[derive(Debug)]
enum JobFailure {
    /// 不可恢复（ffmpeg 缺失、格式不支持、源文件没了）：直接 failed，不重试。
    Fatal(String),
    Retryable(String),
}

impl From<thumbnail::ThumbnailError> for JobFailure {
    fn from(error: thumbnail::ThumbnailError) -> Self {
        let message = error.to_string();
        if error.is_fatal() {
            Self::Fatal(message)
        } else {
            Self::Retryable(message)
        }
    }
}

pub struct AnalysisWorker {
    db: Db,
    ffmpeg_path: Option<PathBuf>,
    thumbnail_dir: PathBuf,
    events: broadcast::Sender<SseEvent>,
    clip: Arc<ClipService>,
    sem_total: Arc<Semaphore>,
    sem_image: Arc<Semaphore>,
    sem_video: Arc<Semaphore>,
    sem_hash: Arc<Semaphore>,
    /// ONNX Session 互斥，同时只跑 1 个 embed。
    sem_embed: Arc<Semaphore>,
    stopped: AtomicBool,
}

impl AnalysisWorker {
    pub fn new(
        db: Db,
        ffmpeg_path: Option<PathBuf>,
        thumbnail_dir: PathBuf,
        events: broadcast::Sender<SseEvent>,
        clip: Arc<ClipService>,
    ) -> Self {
        Self {
            db,
            ffmpeg_path,
            thumbnail_dir,
            events,
            clip,
            sem_total: Arc::new(Semaphore::new(16)),
            sem_image: Arc::new(Semaphore::new(8)),
            sem_video: Arc::new(Semaphore::new(2)),
            sem_hash: Arc::new(Semaphore::new(4)),
            sem_embed: Arc::new(Semaphore::new(1)),
            stopped: AtomicBool::new(false),
        }
    }

    /// 调度循环：进程内只启一个。`shutdown` 触发后不再取新任务，在途任务允许跑完。
    pub async fn run(self: Arc<Self>, shutdown: tokio_util::sync::CancellationToken) {
        loop {
            if shutdown.is_cancelled() || self.stopped.load(Ordering::Relaxed) {
                break;
            }

            // 先拿总许可再取任务：取任务就会把状态改成 running，没许可时不能提前占坑。
            let permit = tokio::select! {
                biased;
                _ = shutdown.cancelled() => break,
                permit = self.sem_total.clone().acquire_owned() => match permit {
                    Ok(permit) => permit,
                    Err(_) => break,
                },
            };

            match self.fetch_next_job().await {
                Ok(Some(job)) => {
                    let worker = Arc::clone(&self);
                    tokio::spawn(async move {
                        worker.execute_job(job, permit).await;
                    });
                }
                Ok(None) => {
                    drop(permit);
                    tokio::select! {
                        _ = shutdown.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                    }
                }
                Err(error) => {
                    drop(permit);
                    tracing::error!(%error, "取分析任务失败");
                    tokio::select! {
                        _ = shutdown.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                    }
                }
            }
        }

        self.stopped.store(true, Ordering::Relaxed);
    }

    async fn fetch_next_job(&self) -> anyhow::Result<Option<JobRow>> {
        let now = now_rfc3339();
        let job = sqlx::query_as::<_, JobRow>(
            "UPDATE analysis_jobs
             SET state = 'running', started_at = ?
             WHERE id = (
                 SELECT id FROM analysis_jobs
                 WHERE state = 'pending'
                 ORDER BY priority DESC, created_at ASC
                 LIMIT 1
             )
             RETURNING id, asset_id, job_type, state, priority, attempts, max_attempts,
                       error_message, result_json, created_at, started_at, finished_at",
        )
        .bind(&now)
        .fetch_optional(self.db.pool())
        .await?;
        Ok(job)
    }

    async fn execute_job(self: Arc<Self>, job: JobRow, _permit: tokio::sync::OwnedSemaphorePermit) {
        let result = match job.job_type.as_str() {
            JOB_THUMBNAIL => self.run_thumbnail(&job).await,
            JOB_HASH_FULL => self.run_hash_full(&job).await,
            JOB_COLOR => self.run_color(&job).await,
            JOB_EMBED => self.run_embed(&job).await,
            other => Err(JobFailure::Fatal(format!("未知任务类型: {other}"))),
        };

        match result {
            Ok(payload) => {
                self.mark_done(&job, payload).await;
                if job.job_type == JOB_THUMBNAIL {
                    self.maybe_enqueue_embed_after_thumbnail(&job.asset_id).await;
                }
            }
            Err(failure) => self.handle_failure(&job, failure).await,
        }
    }

    async fn run_thumbnail(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        let asset = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        let source = PathBuf::from(&asset.file_path);
        if !source.exists() {
            return Err(JobFailure::Fatal(format!(
                "源文件不存在: {}",
                asset.file_path
            )));
        }

        // 视频/音频同时只跑 2 个，图片 8 个。
        let kind = thumbnail::media_kind(asset.extension.as_deref());
        let _type_permit = match kind {
            thumbnail::MediaKind::Video | thumbnail::MediaKind::Audio => {
                self.sem_video.clone().acquire_owned().await
            }
            _ => self.sem_image.clone().acquire_owned().await,
        }
        .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let set = thumbnail::generate_all(
            &asset.id,
            &source,
            asset.extension.as_deref(),
            &self.thumbnail_dir,
            self.ffmpeg_path.clone(),
        )
        .await?;

        thumbnail::persist(&self.db, &asset.id, &set)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        let sizes = set
            .items
            .iter()
            .map(|item| {
                serde_json::json!({
                    "size": item.size.as_str(),
                    "width": item.width,
                    "height": item.height,
                })
            })
            .collect::<Vec<_>>();

        Ok(serde_json::json!({ "sizes": sizes }))
    }

    async fn run_hash_full(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        let _type_permit = self
            .sem_hash
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let asset = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        let path = PathBuf::from(&asset.file_path);
        let full_hash = tokio::task::spawn_blocking(move || hash::full_hash(&path))
            .await
            .map_err(|error| JobFailure::Retryable(format!("哈希任务 panic: {error}")))?
            .map_err(|error| JobFailure::Retryable(format!("计算完整哈希失败: {error}")))?;

        let now = now_rfc3339();
        let asset_id = job.asset_id.clone();
        let hash_value = full_hash.clone();
        self.db
            .write(move |pool| async move {
                sqlx::query("UPDATE assets SET full_hash = ?, updated_at = ? WHERE id = ?")
                    .bind(&hash_value)
                    .bind(&now)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
                Ok(())
            })
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        Ok(serde_json::json!({ "full_hash": full_hash }))
    }

    /// 主色提取。
    ///
    /// 非图片（视频/音频/psd）直接返回成功并标记 `skipped`：返回 `Err` 会白白重试三次，
    /// 队列里还会一直挂着失败任务。
    async fn run_color(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        let asset = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        if !color::is_supported_extension(asset.extension.as_deref()) {
            return Ok(serde_json::json!({ "skipped": "not_image" }));
        }

        let source = PathBuf::from(&asset.file_path);
        if !source.exists() {
            return Err(JobFailure::Fatal(format!(
                "源文件不存在: {}",
                asset.file_path
            )));
        }

        // 解码属于 CPU 密集活，和缩略图共用图片并发上限。
        let _type_permit = self
            .sem_image
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let decode_path = source.clone();
        let (dominant, palette) =
            tokio::task::spawn_blocking(move || color::extract_colors(&decode_path))
                .await
                .map_err(|error| JobFailure::Retryable(format!("颜色任务 panic: {error}")))?
                .map_err(|error| {
                    // 文件可能正在被写入：按可重试处理，耗尽次数后自然落终态。
                    JobFailure::Retryable(format!("提取主色失败: {error:#}"))
                })?;

        let palette_json = serde_json::to_string(&palette)
            .map_err(|error| JobFailure::Retryable(format!("序列化调色板失败: {error}")))?;

        let now = now_rfc3339();
        let asset_id = job.asset_id.clone();
        let dominant_value = dominant.clone();
        self.db
            .write(move |pool| async move {
                sqlx::query(
                    "UPDATE assets
                     SET color_dominant = ?, color_palette = ?, updated_at = ?
                     WHERE id = ?",
                )
                .bind(&dominant_value)
                .bind(&palette_json)
                .bind(&now)
                .bind(&asset_id)
                .execute(&pool)
                .await?;
                Ok(())
            })
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        Ok(serde_json::json!({
            "color_dominant": dominant,
            "color_palette": palette,
        }))
    }

    async fn run_embed(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        if !self.clip.is_clip_enabled() {
            return Ok(serde_json::json!({ "skipped": "clip_disabled" }));
        }

        let asset = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        if !embed::is_embeddable_extension(asset.extension.as_deref()) {
            return Ok(serde_json::json!({ "skipped": "unsupported" }));
        }

        let path = match embed::resolve_encode_path(
            &self.db,
            &asset.id,
            &asset.file_path,
            asset.extension.as_deref(),
        )
        .await
        .map_err(|error| JobFailure::Retryable(error.to_string()))?
        {
            Ok(path) => path,
            Err(EncodePathPending::WaitingThumbnail) => {
                return Err(JobFailure::Retryable("等待缩略图".into()));
            }
            Err(EncodePathPending::MissingSource(path)) => {
                return Err(JobFailure::Fatal(format!("源文件不存在: {path}")));
            }
            Err(EncodePathPending::Unsupported) => {
                return Ok(serde_json::json!({ "skipped": "unsupported" }));
            }
        };

        let _permit = self
            .sem_embed
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let clip = Arc::clone(&self.clip);
        let encode_path = path.clone();
        let (model_id, dim, embedding) = tokio::task::spawn_blocking(move || {
            let embedding = clip.encode_image_path(&encode_path)?;
            let model_id = clip.model_id_loaded()?;
            let dim = embedding.len();
            Ok::<_, model_runtime::ModelError>((model_id, dim, embedding))
        })
        .await
        .map_err(|error| JobFailure::Retryable(format!("embed 任务 panic: {error}")))?
        .map_err(|error| JobFailure::Retryable(format!("CLIP 编码失败: {error}")))?;

        embed::upsert_embedding(
            &self.db,
            &job.asset_id,
            &model_id,
            dim as i64,
            &embedding,
        )
        .await
        .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        Ok(serde_json::json!({
            "model_id": model_id,
            "dim": dim,
        }))
    }

    async fn maybe_enqueue_embed_after_thumbnail(&self, asset_id: &str) {
        if !self.clip.is_clip_enabled() {
            return;
        }
        let Ok(Some(asset)) = super::db::get_asset(&self.db, asset_id).await else {
            return;
        };
        if !embed::is_embeddable_extension(asset.extension.as_deref()) {
            return;
        }
        if let Err(error) =
            enqueue_job(&self.db, asset_id, JOB_EMBED, embed::EMBED_PRIORITY).await
        {
            tracing::warn!(asset_id, %error, "缩略图完成后入队 embed 失败");
        }
    }

    async fn mark_done(&self, job: &JobRow, payload: serde_json::Value) {
        let now = now_rfc3339();
        let job_id = job.id.clone();
        let result_json = payload.to_string();
        let update = self
            .db
            .write(move |pool| async move {
                sqlx::query(
                    "UPDATE analysis_jobs
                     SET state = 'done', finished_at = ?, result_json = ?, error_message = NULL
                     WHERE id = ?",
                )
                .bind(&now)
                .bind(&result_json)
                .bind(&job_id)
                .execute(&pool)
                .await?;
                Ok(())
            })
            .await;

        if let Err(error) = update {
            tracing::error!(job_id = %job.id, %error, "标记任务完成失败");
        }

        let _ = self
            .events
            .send(SseEvent::AnalysisDone(AnalysisDonePayload {
                asset_id: job.asset_id.clone(),
                job_type: job.job_type.clone(),
            }));
    }

    async fn handle_failure(&self, job: &JobRow, failure: JobFailure) {
        let (message, fatal) = match failure {
            JobFailure::Fatal(message) => (message, true),
            JobFailure::Retryable(message) => (message, false),
        };
        let attempts = job.attempts + 1;
        let final_failure = fatal || attempts >= job.max_attempts;

        tracing::warn!(
            job_id = %job.id,
            asset_id = %job.asset_id,
            job_type = %job.job_type,
            attempts,
            fatal,
            error = %message,
            "分析任务失败"
        );

        let now = now_rfc3339();
        let job_id = job.id.clone();
        let error_message = message.clone();
        let update = self
            .db
            .write(move |pool| async move {
                if final_failure {
                    sqlx::query(
                        "UPDATE analysis_jobs
                         SET state = 'failed', attempts = ?, error_message = ?,
                             finished_at = ?, started_at = NULL
                         WHERE id = ?",
                    )
                    .bind(attempts)
                    .bind(&error_message)
                    .bind(&now)
                    .bind(&job_id)
                    .execute(&pool)
                    .await?;
                } else {
                    // 降低优先级，让同素材的其他任务先跑；队列空时自然会重试到这里。
                    sqlx::query(
                        "UPDATE analysis_jobs
                         SET state = 'pending', attempts = ?, error_message = ?,
                             priority = priority - 1, started_at = NULL
                         WHERE id = ?",
                    )
                    .bind(attempts)
                    .bind(&error_message)
                    .bind(&job_id)
                    .execute(&pool)
                    .await?;
                }
                Ok(())
            })
            .await;

        if let Err(error) = update {
            tracing::error!(job_id = %job.id, %error, "更新任务失败状态出错");
        }

        let _ = self
            .events
            .send(SseEvent::AnalysisFailed(AnalysisFailedPayload {
                asset_id: job.asset_id.clone(),
                job_type: job.job_type.clone(),
                error: message,
            }));
    }
}

/// 只给测试用：直接跑一次取任务 + 执行，不启调度循环。
#[cfg(test)]
pub(crate) async fn run_job_once(worker: &AnalysisWorker, job: JobRow) {
    let result = match job.job_type.as_str() {
        JOB_THUMBNAIL => worker.run_thumbnail(&job).await,
        JOB_HASH_FULL => worker.run_hash_full(&job).await,
        JOB_COLOR => worker.run_color(&job).await,
        JOB_EMBED => worker.run_embed(&job).await,
        other => Err(JobFailure::Fatal(format!("未知任务类型: {other}"))),
    };
    match result {
        Ok(payload) => worker.mark_done(&job, payload).await,
        Err(failure) => worker.handle_failure(&job, failure).await,
    }
}

/// 便于测试构造事件通道。
pub fn event_channel() -> broadcast::Sender<SseEvent> {
    let (tx, _) = broadcast::channel(256);
    tx
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    struct Fixture {
        db: Db,
        dir: tempfile::TempDir,
        worker: AnalysisWorker,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("analysis.db")).await.unwrap();
        let models = model_runtime::ModelManager::open(dir.path().join("models")).unwrap();
        let clip = Arc::new(super::super::embed::ClipService::new(Arc::new(models)));
        let worker = AnalysisWorker::new(
            db.clone(),
            None,
            dir.path().join("thumbnails"),
            event_channel(),
            clip,
        );
        Fixture { db, dir, worker }
    }

    async fn insert_asset(
        db: &Db,
        dir: &Path,
        name: &str,
        bytes: &[u8],
        extension: &str,
    ) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
        )
        .bind(&id)
        .bind(path.to_string_lossy().to_string())
        .bind(name)
        .bind(extension)
        .bind(bytes.len() as i64)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    async fn insert_job(db: &Db, asset_id: &str, job_type: &str, max_attempts: i64) -> JobRow {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO analysis_jobs
                 (id, asset_id, job_type, state, priority, attempts, max_attempts, created_at)
             VALUES (?, ?, ?, 'pending', 10, 0, ?, ?)",
        )
        .bind(&id)
        .bind(asset_id)
        .bind(job_type)
        .bind(max_attempts)
        .bind(now_rfc3339())
        .execute(db.pool())
        .await
        .unwrap();

        sqlx::query_as::<_, JobRow>(
            "SELECT id, asset_id, job_type, state, priority, attempts, max_attempts,
                    error_message, result_json, created_at, started_at, finished_at
             FROM analysis_jobs WHERE id = ?",
        )
        .bind(&id)
        .fetch_one(db.pool())
        .await
        .unwrap()
    }

    async fn job_state(db: &Db, id: &str) -> (String, i64, Option<String>, Option<String>) {
        sqlx::query_as(
            "SELECT state, attempts, finished_at, error_message FROM analysis_jobs WHERE id = ?",
        )
        .bind(id)
        .fetch_one(db.pool())
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn hash_full_job_updates_asset_hash() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "a.bin", b"hello", "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_HASH_FULL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, _) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "done");
        assert_eq!(attempts, 0, "成功不该增加 attempts");
        assert!(finished_at.is_some());

        let full_hash: Option<String> =
            sqlx::query_scalar("SELECT full_hash FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(
            full_hash.unwrap(),
            blake3::hash(b"hello").to_hex().to_string()
        );
    }

    #[tokio::test]
    async fn unknown_job_type_fails_without_retry() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "b.png", b"x", "png").await;
        // 用真正没有 handler 的类型：color 在迭代 04 已实现。
        let job = insert_job(&fx.db, &asset_id, "bogus_job", 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, error) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "failed");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
        assert!(error.unwrap().contains("未知任务类型"));
    }

    #[tokio::test]
    async fn broken_image_job_hits_terminal_failure() {
        let fx = fixture().await;
        // 内容是垃圾字节但扩展名是 png：image 解码失败。
        let asset_id =
            insert_asset(&fx.db, fx.dir.path(), "broken.png", b"not-an-image", "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_THUMBNAIL, 1).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, error) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "failed", "达到 max_attempts 必须落终态");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
        assert!(error.is_some());
    }

    #[tokio::test]
    async fn missing_ffmpeg_is_fatal_and_not_retried() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "clip.mp4", b"fake-video", "mp4").await;
        let job = insert_job(&fx.db, &asset_id, JOB_THUMBNAIL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, error) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "failed", "ffmpeg 缺失属于不可恢复，不该重试");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
        assert!(error.unwrap().contains("ffmpeg"));
    }

    #[tokio::test]
    async fn image_thumbnail_job_writes_three_sizes() {
        let fx = fixture().await;
        let mut png = Vec::new();
        {
            let image = image::RgbImage::from_pixel(320, 240, image::Rgb([1, 2, 3]));
            let mut cursor = std::io::Cursor::new(&mut png);
            image::DynamicImage::ImageRgb8(image)
                .write_to(&mut cursor, image::ImageFormat::Png)
                .unwrap();
        }
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "pic.png", &png, "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_THUMBNAIL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, _, _, error) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "done", "{error:?}");

        let sizes: Vec<(String,)> = sqlx::query_as(
            "SELECT size_type FROM thumbnails WHERE asset_id = ? ORDER BY size_type",
        )
        .bind(&asset_id)
        .fetch_all(fx.db.pool())
        .await
        .unwrap();
        assert_eq!(sizes.len(), 3);

        let (width, height): (Option<i64>, Option<i64>) =
            sqlx::query_as("SELECT width, height FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!((width, height), (Some(320), Some(240)));
    }

    /// 直接插一条 `running`，模拟进程被杀时留在表里的行。
    async fn insert_running_job(
        db: &Db,
        asset_id: &str,
        job_type: &str,
        attempts: i64,
        max_attempts: i64,
    ) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO analysis_jobs
                 (id, asset_id, job_type, state, priority, attempts, max_attempts, created_at, started_at)
             VALUES (?, ?, ?, 'running', 10, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(asset_id)
        .bind(job_type)
        .bind(attempts)
        .bind(max_attempts)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn retryable_failure_requeues_with_lower_priority() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "u.png", b"x", "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_THUMBNAIL, 3).await;
        assert_eq!(job.priority, 10);

        fx.worker
            .handle_failure(&job, JobFailure::Retryable("临时失败".to_string()))
            .await;

        let (state, attempts, finished_at, error) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "pending", "还有重试次数应回队列而不是落终态");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_none());
        assert_eq!(error.unwrap(), "临时失败");

        let priority: i32 = sqlx::query_scalar("SELECT priority FROM analysis_jobs WHERE id = ?")
            .bind(&job.id)
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(priority, 9, "重试要降优先级，让同素材其他任务先跑");
    }

    #[tokio::test]
    async fn recover_stale_jobs_requeues_when_attempts_left() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "r.png", b"x", "png").await;
        let job_id = insert_running_job(&fx.db, &asset_id, JOB_THUMBNAIL, 0, 3).await;

        let affected = recover_stale_jobs(&fx.db).await.unwrap();
        assert_eq!(affected, 1);

        let (state, attempts, finished_at, error) = job_state(&fx.db, &job_id).await;
        assert_eq!(state, "pending", "还有重试次数就回队列");
        assert_eq!(attempts, 1, "中断也算一次尝试");
        assert!(finished_at.is_none());
        assert!(error.unwrap().contains("进程重启"));

        let started_at: Option<String> =
            sqlx::query_scalar("SELECT started_at FROM analysis_jobs WHERE id = ?")
                .bind(&job_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert!(started_at.is_none(), "回收时必须清 started_at");
    }

    #[tokio::test]
    async fn recover_stale_jobs_fails_when_attempts_exhausted() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "s.png", b"x", "png").await;
        // attempts=2、max=3：再加一次就达到上限。
        let job_id = insert_running_job(&fx.db, &asset_id, JOB_THUMBNAIL, 2, 3).await;

        recover_stale_jobs(&fx.db).await.unwrap();

        let (state, attempts, finished_at, _) = job_state(&fx.db, &job_id).await;
        assert_eq!(state, "failed", "耗尽重试必须落终态，避免无限重启");
        assert_eq!(attempts, 3);
        assert!(finished_at.is_some());
    }

    #[tokio::test]
    async fn recover_stale_jobs_ignores_other_states() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "t.png", b"x", "png").await;
        let pending = insert_job(&fx.db, &asset_id, JOB_HASH_FULL, 3).await;

        let affected = recover_stale_jobs(&fx.db).await.unwrap();
        assert_eq!(affected, 0);

        let (state, attempts, _, _) = job_state(&fx.db, &pending.id).await;
        assert_eq!(state, "pending");
        assert_eq!(attempts, 0);
    }

    #[tokio::test]
    async fn deleted_source_file_is_terminal_failure() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "c.png", b"x", "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_THUMBNAIL, 3).await;

        // 入队后源文件被删：重试也没用，应直接落终态。
        std::fs::remove_file(fx.dir.path().join("c.png")).unwrap();
        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, _) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "failed");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
    }

    fn solid_png(rgb: [u8; 3], width: u32, height: u32) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(width, height, image::Rgb(rgb));
        let mut png = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut png);
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut cursor, image::ImageFormat::Png)
            .unwrap();
        png
    }

    #[tokio::test]
    async fn color_job_writes_dominant_and_palette() {
        let fx = fixture().await;
        let png = solid_png([0, 0, 255], 64, 64);
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "blue.png", &png, "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_COLOR, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, _, _, error) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "done", "{error:?}");

        let row: (Option<String>, Option<String>) =
            sqlx::query_as("SELECT color_dominant, color_palette FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(row.0.as_deref(), Some("#0000ff"));

        let palette: Vec<String> = serde_json::from_str(&row.1.unwrap()).unwrap();
        assert_eq!(
            palette,
            vec!["#0000ff".to_string()],
            "调色板必须是合法 JSON 数组"
        );
    }

    #[tokio::test]
    async fn color_job_skips_non_image_without_retry() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "clip.mp4", b"fake-video", "mp4").await;
        let job = insert_job(&fx.db, &asset_id, JOB_COLOR, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, _, _) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "done", "非图片应视为成功跳过");
        assert_eq!(attempts, 0);

        let dominant: Option<String> =
            sqlx::query_scalar("SELECT color_dominant FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert!(dominant.is_none());
    }

    #[tokio::test]
    async fn color_backfill_only_targets_images_without_color() {
        let fx = fixture().await;
        // 图片缺主色 → 需要补
        let pending = insert_asset(&fx.db, fx.dir.path(), "p.png", b"x", "png").await;
        // 图片已有主色 → 不补
        let done = insert_asset(&fx.db, fx.dir.path(), "d.png", b"y", "png").await;
        sqlx::query("UPDATE assets SET color_dominant = '#ffffff' WHERE id = ?")
            .bind(&done)
            .execute(fx.db.pool())
            .await
            .unwrap();
        // 视频 → 不补
        insert_asset(&fx.db, fx.dir.path(), "v.mp4", b"z", "mp4").await;

        let count = enqueue_color_backfill(&fx.db, 1000).await.unwrap();
        assert_eq!(count, 1);

        let queued: Vec<(String, String)> =
            sqlx::query_as("SELECT asset_id, job_type FROM analysis_jobs")
                .fetch_all(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(queued, vec![(pending, JOB_COLOR.to_string())]);

        // 再跑一次不会重复入队（已有 color 任务行）。
        assert_eq!(enqueue_color_backfill(&fx.db, 1000).await.unwrap(), 0);
    }
}
