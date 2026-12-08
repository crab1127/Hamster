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
    asr::{self, AsrEngine},
    color,
    embed::{self, ClipService, EncodePathPending, JOB_EMBED},
    events::{AnalysisDonePayload, AnalysisFailedPayload, SseEvent},
    hash,
    models::JobRow,
    probe,
    subtitle,
    text_embed::{reenqueue_if_described, TextEmbedService, JOB_EMBED_TEXT, STALE_DESCRIPTION},
    thumbnail,
};

pub use super::asr::JOB_TRANSCRIBE;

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

/// 最近一次转写任务的状态（前端按钮轮询用）。
pub async fn transcribe_status(
    db: &Db,
    asset_id: &str,
) -> anyhow::Result<hdm_api_contract::TranscribeStatusDTO> {
    type StatusRow = (String, String, Option<String>, Option<String>, Option<String>);
    let row: Option<StatusRow> =
        sqlx::query_as(
            "SELECT id, state, error_message, started_at, finished_at
             FROM analysis_jobs WHERE asset_id = ? AND job_type = ?
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(asset_id)
        .bind(JOB_TRANSCRIBE)
        .fetch_optional(db.pool())
        .await?;

    Ok(match row {
        Some((job_id, state, error, started, finished)) => hdm_api_contract::TranscribeStatusDTO {
            asset_id: asset_id.to_string(),
            state,
            job_id: Some(job_id),
            error,
            started_at: started,
            finished_at: finished,
        },
        None => hdm_api_contract::TranscribeStatusDTO {
            asset_id: asset_id.to_string(),
            state: "none".to_string(),
            job_id: None,
            error: None,
            started_at: None,
            finished_at: None,
        },
    })
}

/// 任务中心用的一条活跃任务快照（`pending` / `running` / `failed`）。
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ActiveJobRow {
    pub id: String,
    pub asset_id: String,
    pub job_type: String,
    pub state: String,
    pub attempts: i64,
    pub max_attempts: i64,
    pub error_message: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    /// 素材展示名（JOIN `assets`）；素材被彻底删掉时为 `None`。
    pub file_name: Option<String>,
}

/// 列出还在队列里、或失败待处理的分析任务。
///
/// 三个约束必须遵守：
/// 1. `analysis_jobs` **没有 `updated_at` 列**，排序只能用 `created_at`；
/// 2. completed 行会随使用无限累积，所以只取三种状态并**强制 `LIMIT`**；
/// 3. 排序是「运行中 → 失败 → 排队」：`failed` 必须排在 `pending` 前面，
///    否则几千条排队任务会把失败任务挤出 `LIMIT` 窗口，用户根本看不到。
pub async fn list_active_jobs(db: &Db, limit: i64) -> anyhow::Result<Vec<ActiveJobRow>> {
    let rows = sqlx::query_as::<_, ActiveJobRow>(
        "SELECT j.id, j.asset_id, j.job_type, j.state, j.attempts, j.max_attempts,
                j.error_message, j.created_at, j.started_at,
                a.file_name AS file_name
         FROM analysis_jobs j
         LEFT JOIN assets a ON a.id = j.asset_id
         WHERE j.state IN ('pending', 'running', 'failed')
         ORDER BY CASE j.state WHEN 'running' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,
                  j.created_at ASC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(db.pool())
    .await?;
    Ok(rows)
}

/// 按 `job_type + state` 统计活跃任务数量。
///
/// 分组摘要要的是真实总数，不能拿 `list_active_jobs` 的结果算（那个被 `LIMIT` 截过）。
pub async fn count_active_jobs(db: &Db) -> anyhow::Result<Vec<(String, String, i64)>> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT job_type, state, COUNT(*)
         FROM analysis_jobs
         WHERE state IN ('pending', 'running', 'failed')
         GROUP BY job_type, state",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows)
}

/// 取消一条分析任务，只对 `pending` / `running` 生效。
///
/// 正在跑的那次不会被打断（没有 per-job 的 CancellationToken），但
/// `mark_done` / `handle_failure` 的 UPDATE 都带了 `state = 'running'` 条件，
/// 所以跑完后**不会把 cancelled 覆盖回 done**，状态机不会倒退。
pub async fn cancel_job(db: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_string();
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let result = sqlx::query(
            "UPDATE analysis_jobs
             SET state = 'cancelled', finished_at = ?, error_message = NULL
             WHERE id = ? AND state IN ('pending', 'running')",
        )
        .bind(&now)
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected() > 0)
    })
    .await
}

/// 重试一条失败的分析任务（`failed` → `pending`）。
///
/// 用 `UPDATE OR IGNORE`：`idx_jobs_active_unique` 只约束 `pending` / `running`，
/// 若同一素材同类型已经有新任务在排队，这里撞索引就跳过并返回 `false`，
/// 由上层提示「已有同类任务在排队」，而不是报 500。
pub async fn retry_job(db: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_string();
    db.write(move |pool| async move {
        let result = sqlx::query(
            "UPDATE OR IGNORE analysis_jobs
             SET state = 'pending', attempts = 0, priority = 0,
                 error_message = NULL, started_at = NULL, finished_at = NULL
             WHERE id = ? AND state = 'failed'",
        )
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected() > 0)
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

/// 历史素材元数据回填（D-062）：把「视频/音频但 `duration_ms` 为空」的素材重新入队
/// `thumbnail`。
///
/// 为什么不写迁移：SQLite 解不了媒体，回填必须发生在运行期且能重试。
/// 代价很小——缩略图文件已存在时 `is_reusable` 直接复用，只多一次 `ffmpeg -i` 探测。
///
/// 只跳过 `pending` / `running`：`done` 恰恰是本轮要修的存量（修复前跑的缩略图任务
/// 就是 `done` 但 `duration_ms` 仍为 NULL），而 `failed` 允许重试——用户可能是事后
/// 才在设置页装上 ffmpeg。
pub async fn enqueue_metadata_backfill(db: &Db, limit: i64) -> anyhow::Result<u64> {
    if limit <= 0 {
        return Ok(0);
    }

    let sql = format!(
        "SELECT a.id FROM assets a
         WHERE a.deleted_at IS NULL
           AND a.duration_ms IS NULL
           AND a.extension IN ({})
           AND NOT EXISTS (
               SELECT 1 FROM analysis_jobs j
               WHERE j.asset_id = a.id
                 AND j.job_type = ?
                 AND j.state IN ('pending', 'running')
           )
         ORDER BY a.created_at ASC
         LIMIT ?",
        thumbnail::av_extension_sql_list()
    );

    let rows: Vec<(String,)> = sqlx::query_as(&sql)
        .bind(JOB_THUMBNAIL)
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
                 VALUES (?, ?, ?, 'pending', 4, 0, ?)",
            )
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&asset_id)
            .bind(JOB_THUMBNAIL)
            .bind(&now)
            .execute(&pool)
            .await?;
        }
        Ok(())
    })
    .await?;

    tracing::info!(count, "存量音视频缺少时长，已补入缩略图任务（顺带探测元数据）");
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
    /// ffmpeg 在每次任务执行时解析（D-060）：设置页装完立刻生效，不用重启。
    tools: Arc<model_runtime::ToolManager>,
    thumbnail_dir: PathBuf,
    events: broadcast::Sender<SseEvent>,
    clip: Arc<ClipService>,
    text: Arc<TextEmbedService>,
    sem_total: Arc<Semaphore>,
    sem_image: Arc<Semaphore>,
    sem_video: Arc<Semaphore>,
    sem_hash: Arc<Semaphore>,
    /// ONNX Session 互斥，同时只跑 1 个 embed。
    sem_embed: Arc<Semaphore>,
    /// 文本编码比图像便宜得多，给 2 个许可。
    sem_text: Arc<Semaphore>,
    /// 转写同时只跑 1 个：whisper 4 线程 + ffmpeg 已经把 4 核吃满。
    sem_asr: Arc<Semaphore>,
    /// 转写临时目录（`{data_dir}/tmp/asr`）。
    asr_tmp: PathBuf,
    /// 字幕 sidecar 目录：ASR 产物要落这里才能被检索 / 播放器读到。
    subtitles_dir: PathBuf,
    stopped: AtomicBool,
}

impl AnalysisWorker {
    // 转写临时目录与字幕目录是新加的两个路径，参数超过 7 个；拆成配置结构体会
    // 牵动 lib.rs 与测试，收益不大，这里显式豁免。
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        db: Db,
        tools: Arc<model_runtime::ToolManager>,
        thumbnail_dir: PathBuf,
        events: broadcast::Sender<SseEvent>,
        clip: Arc<ClipService>,
        text: Arc<TextEmbedService>,
        asr_tmp: PathBuf,
        subtitles_dir: PathBuf,
    ) -> Self {
        Self {
            db,
            tools,
            thumbnail_dir,
            events,
            clip,
            text,
            sem_total: Arc::new(Semaphore::new(16)),
            sem_image: Arc::new(Semaphore::new(8)),
            sem_video: Arc::new(Semaphore::new(2)),
            sem_hash: Arc::new(Semaphore::new(4)),
            sem_embed: Arc::new(Semaphore::new(1)),
            sem_text: Arc::new(Semaphore::new(2)),
            sem_asr: Arc::new(Semaphore::new(1)),
            asr_tmp,
            subtitles_dir,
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
            JOB_EMBED_TEXT => self.run_embed_text(&job).await,
            JOB_TRANSCRIBE => self.run_transcribe(&job).await,
            subtitle::JOB_EMBED_SUBTITLE => self.run_embed_subtitle(&job).await,
            other => Err(JobFailure::Fatal(format!("未知任务类型: {other}"))),
        };

        let stale = matches!(
            &result,
            Ok(payload) if payload.get("skipped").and_then(|v| v.as_str()) == Some(STALE_DESCRIPTION)
        );

        match result {
            Ok(payload) => {
                self.mark_done(&job, payload).await;
                if job.job_type == JOB_THUMBNAIL {
                    self.maybe_enqueue_embed_after_thumbnail(&job.asset_id).await;
                }
                // 编码期间描述又变了：旧任务已 done（唯一活跃索引释放），补一次新任务。
                if stale {
                    reenqueue_if_described(&self.db, &job.asset_id).await;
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

        let ffmpeg = self.tools.executable(model_runtime::ToolId::Ffmpeg);
        let set = thumbnail::generate_all(
            &asset.id,
            &source,
            asset.extension.as_deref(),
            &self.thumbnail_dir,
            ffmpeg.clone(),
        )
        .await?;

        thumbnail::persist(&self.db, &asset.id, &set)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        // 视频/音频的宽高、时长、帧率只能问 ffmpeg（图片已经在 persist 里拿到宽高）。
        // 探测失败不判任务失败：缩略图是主产物，元数据缺失只是详情面板少几行（D-062）。
        let mut probed = serde_json::Value::Null;
        if matches!(
            kind,
            thumbnail::MediaKind::Video | thumbnail::MediaKind::Audio
        ) {
            if let Some(ffmpeg) = &ffmpeg {
                match probe::probe(ffmpeg, &source).await {
                    Ok(media) if !media.is_empty() => {
                        if let Err(error) = probe::persist(&self.db, &asset.id, &media).await {
                            tracing::warn!(
                                asset_id = %asset.id,
                                error = %format!("{error:#}"),
                                "媒体元数据写库失败"
                            );
                        }
                        probed = serde_json::json!({
                            "width": media.width,
                            "height": media.height,
                            "duration_ms": media.duration_ms,
                            "fps": media.fps,
                            "sample_rate": media.sample_rate,
                            "channels": media.channels,
                        });
                    }
                    Ok(_) => {}
                    Err(reason) => {
                        tracing::warn!(asset_id = %asset.id, reason, "媒体元数据探测失败");
                    }
                }
            }
        }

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

        Ok(serde_json::json!({ "sizes": sizes, "probe": probed }))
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

    /// 描述文本向量：任务执行时**重读**最新 description，不用入队时的快照（D-059）。
    ///
    /// 两个刻意的取舍：
    /// - 描述为空不报错，算成功跳过（删掉可能残留的旧向量），否则每次都能重试三次；
    /// - 编码完再复查一次描述，期间被改过就丢掉刚写的行，避免脏向量。
    async fn run_embed_text(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        if !self.text.is_enabled() {
            return Ok(serde_json::json!({ "skipped": "text_model_disabled" }));
        }
        let model_id = self
            .text
            .enabled_model_id()
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("embedding_text 模型未启用".into()))?;

        let asset = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        let Some(description) = asset
            .description
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
        else {
            embed::delete_embedding(&self.db, &job.asset_id, &model_id)
                .await
                .map_err(|error| JobFailure::Retryable(error.to_string()))?;
            return Ok(serde_json::json!({ "skipped": "no_description" }));
        };

        let _permit = self
            .sem_text
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let service = Arc::clone(&self.text);
        let passage = description.clone();
        let (model_id, dim, embedding) = tokio::task::spawn_blocking(move || {
            let embedding = service.encode_passage(&passage)?;
            let model_id = service.model_id_loaded()?;
            let dim = embedding.len();
            Ok::<_, model_runtime::ModelError>((model_id, dim, embedding))
        })
        .await
        .map_err(|error| JobFailure::Retryable(format!("embed_text 任务 panic: {error}")))?
        .map_err(|error| JobFailure::Retryable(format!("文本编码失败: {error}")))?;

        embed::upsert_embedding(
            &self.db,
            &job.asset_id,
            &model_id,
            dim as i64,
            &embedding,
        )
        .await
        .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        // 编码期间描述可能又被改了：以库里最新值为准，不一致就删掉刚写的向量。
        let latest = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;
        let current = latest
            .as_ref()
            .and_then(|row| row.description.as_deref())
            .map(str::trim);
        if current != Some(description.as_str()) {
            embed::delete_embedding(&self.db, &job.asset_id, &model_id)
                .await
                .map_err(|error| JobFailure::Retryable(error.to_string()))?;
            return Ok(serde_json::json!({ "skipped": STALE_DESCRIPTION }));
        }

        Ok(serde_json::json!({
            "model_id": model_id,
            "dim": dim,
        }))
    }

    /// 本地转写（迭代 22 / D-069）：抽音轨 → whisper-cli → 走字幕 ingest。
    ///
    /// 失败一律按 `Fatal` 处理：转写是分钟级的 CPU 活，坏文件重试 3 次等于白烧十几分钟，
    /// 让用户看到明确错误再决定是否重跑更合理。
    async fn run_transcribe(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        let asset = super::db::get_asset(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        let kind = thumbnail::media_kind(asset.extension.as_deref());
        if !matches!(
            kind,
            thumbnail::MediaKind::Video | thumbnail::MediaKind::Audio
        ) {
            return Err(JobFailure::Fatal(
                "只有视频 / 音频可以转写".to_string(),
            ));
        }

        let source = PathBuf::from(&asset.file_path);
        if !source.exists() {
            return Err(JobFailure::Fatal(format!(
                "源文件不存在: {}",
                asset.file_path
            )));
        }

        let engine = AsrEngine::resolve(&self.tools, self.text.models())
            .map_err(|missing| JobFailure::Fatal(missing.message().to_string()))?;

        let _permit = self
            .sem_asr
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let work_dir = self.asr_tmp.join(&job.id);
        let outcome = asr::transcribe(&engine, &source, &work_dir, asr::DEFAULT_THREADS).await;
        let output = match outcome {
            Ok(Some(output)) => output,
            // 纯静音：whisper 会幻觉出无意义单字，跳过比写一条假字幕干净。
            Ok(None) => {
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                return Ok(serde_json::json!({ "skipped": "silent_audio" }));
            }
            Err(error) => {
                // 半成品必须清掉，否则下次同 id 复用会读到旧 VTT。
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                return Err(JobFailure::Fatal(format!("转写失败: {error:#}")));
            }
        };

        // 静音 / 纯音乐：whisper 会给出 0 条 cue，此时不写空字幕轨（D-069 第 9 条）。
        let cue_count = match subtitle::read_cues(&output.vtt).await {
            Ok(Some(cues)) => cues.len(),
            Ok(None) => 0,
            Err(error) => {
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                return Err(JobFailure::Fatal(format!("解析 VTT 失败: {error:#}")));
            }
        };
        if cue_count == 0 {
            let _ = tokio::fs::remove_dir_all(&work_dir).await;
            return Ok(serde_json::json!({ "skipped": "empty_transcript" }));
        }

        let ingested = subtitle::ingest_file(
            &self.db,
            &self.subtitles_dir,
            &asset.id,
            &output.lang,
            "asr",
            &output.vtt,
        )
        .await;
        let _ = tokio::fs::remove_dir_all(&work_dir).await;
        let segments = ingested.map_err(|error| JobFailure::Fatal(format!("字幕入库失败: {error:#}")))?;

        Ok(serde_json::json!({
            "lang": output.lang,
            "segments": segments,
            "elapsed_secs": (output.elapsed_secs * 10.0).round() / 10.0,
        }))
    }

    /// 字幕窗口编码（D-069）：按 (asset_id, lang) 重建窗口并写向量。
    ///
    /// 文本模型没启用时直接 `skipped`：没有任何东西可检索，硬失败会让任务反复重试。
    async fn run_embed_subtitle(&self, job: &JobRow) -> Result<serde_json::Value, JobFailure> {
        if !self.text.is_enabled() {
            return Ok(serde_json::json!({ "skipped": "text_model_disabled" }));
        }
        let model_id = self
            .text
            .enabled_model_id()
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("embedding_text 模型未启用".into()))?;

        let tracks = subtitle::list_tracks(&self.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;
        if tracks.is_empty() {
            // 字幕被换过 / 删了：把旧窗口一并清掉，避免检索命中不存在的内容。
            let asset_id = job.asset_id.clone();
            self.db
                .write(move |pool| async move {
                    subtitle::remove_windows_in(&pool, &asset_id).await?;
                    Ok(())
                })
                .await
                .map_err(|error| JobFailure::Retryable(error.to_string()))?;
            return Ok(serde_json::json!({ "skipped": "no_subtitle" }));
        }

        let _permit = self
            .sem_text
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let mut window_count = 0usize;
        for track in tracks {
            let Some(cues) = subtitle::read_cues(
                &subtitle::subtitle_path(&self.subtitles_dir, &job.asset_id, &track.lang),
            )
            .await
            .map_err(|error| JobFailure::Retryable(format!("读字幕失败: {error:#}")))?
            else {
                continue;
            };
            let windows = subtitle::build_windows(&cues);
            if windows.is_empty() {
                continue;
            }

            let service = Arc::clone(&self.text);
            let texts: Vec<String> = windows.iter().map(|w| w.text.clone()).collect();
            let embeddings = tokio::task::spawn_blocking(move || {
                texts
                    .iter()
                    .map(|text| {
                        service
                            .encode_passage(text)
                            .map_err(|error| format!("窗口编码失败: {error}"))
                    })
                    .collect::<Result<Vec<_>, _>>()
            })
            .await
            .map_err(|error| JobFailure::Retryable(format!("窗口编码 panic: {error}")))?
            .map_err(JobFailure::Retryable)?;

            let asset_id = job.asset_id.clone();
            let lang = track.lang.clone();
            let model_id_in = model_id.clone();
            let windows_in = windows.clone();
            self.db
                .write(move |pool| async move {
                    subtitle::replace_windows_in(
                        &pool,
                        &asset_id,
                        &lang,
                        &model_id_in,
                        &windows_in,
                        &embeddings,
                    )
                    .await?;
                    Ok(())
                })
                .await
                .map_err(|error| JobFailure::Retryable(error.to_string()))?;
            window_count += windows.len();
        }

        Ok(serde_json::json!({
            "model_id": model_id,
            "windows": window_count,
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
                     WHERE id = ? AND state = 'running'",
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
                         WHERE id = ? AND state = 'running'",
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
                         WHERE id = ? AND state = 'running'",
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
        JOB_EMBED_TEXT => worker.run_embed_text(&job).await,
        other => Err(JobFailure::Fatal(format!("未知任务类型: {other}"))),
    };
    let stale = matches!(
        &result,
        Ok(payload) if payload.get("skipped").and_then(|v| v.as_str()) == Some(STALE_DESCRIPTION)
    );
    match result {
        Ok(payload) => {
            worker.mark_done(&job, payload).await;
            if stale {
                reenqueue_if_described(&worker.db, &job.asset_id).await;
            }
        }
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
        let text = Arc::new(super::super::text_embed::TextEmbedService::new(
            Arc::clone(clip.models()),
        ));
        // 开发机 PATH 里通常有 ffmpeg，关掉系统兜底才能测「缺 ffmpeg」的分支。
        let tools = Arc::new(
            model_runtime::ToolManager::new(dir.path().join("tools"), None)
                .with_system_lookup(false),
        );
        let worker = AnalysisWorker::new(
            db.clone(),
            tools,
            dir.path().join("thumbnails"),
            event_channel(),
            clip,
            text,
            dir.path().join("tmp").join("asr"),
            dir.path().join("subtitles"),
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

    /// 用 `ModelStore` 直接写 prefs：不校验文件就绪，纯测「已启用」分支。
    async fn enable_text_model(root: &Path, model_id: &str) {
        let store = model_runtime::ModelStore::new(root.join("models")).unwrap();
        store
            .set_enabled(model_runtime::ModelRole::EmbeddingText, Some(model_id))
            .unwrap();
    }

    #[tokio::test]
    async fn embed_text_job_skips_when_model_disabled() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "n.png", b"x", "png").await;
        let job = insert_job(&fx.db, &asset_id, JOB_EMBED_TEXT, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, _, _) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "done", "模型没启用应算成功跳过，不能占着重试次数");
        assert_eq!(attempts, 0);
    }

    #[tokio::test]
    async fn embed_text_job_without_description_purges_vector() {
        let fx = fixture().await;
        enable_text_model(fx.dir.path(), "fake-bge").await;
        let asset_id = insert_asset(&fx.db, fx.dir.path(), "e.png", b"x", "png").await;
        sqlx::query(
            "INSERT INTO asset_embeddings (asset_id, model_id, dim, embedding, updated_at)
             VALUES (?, 'fake-bge', 2, X'0000000000000040', '2026-01-01T00:00:00Z')",
        )
        .bind(&asset_id)
        .execute(fx.db.pool())
        .await
        .unwrap();
        let job = insert_job(&fx.db, &asset_id, JOB_EMBED_TEXT, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, _, _) = job_state(&fx.db, &job.id).await;
        assert_eq!(state, "done");
        assert_eq!(attempts, 0);

        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_embeddings WHERE asset_id = ?")
            .bind(&asset_id)
            .fetch_one(fx.db.pool())
            .await
            .unwrap();
        assert_eq!(rows, 0, "描述为空要删掉旧向量，否则会参与文本召回");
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

    #[tokio::test]
    async fn metadata_backfill_targets_only_av_without_duration() {
        let fx = fixture().await;
        // 视频缺时长 → 要补
        let video = insert_asset(&fx.db, fx.dir.path(), "v.mp4", b"x", "mp4").await;
        // 音频缺时长 → 要补
        let audio = insert_asset(&fx.db, fx.dir.path(), "a.mp3", b"y", "mp3").await;
        // 图片永远没有 duration，但不需要 ffmpeg 探测 → 不补
        insert_asset(&fx.db, fx.dir.path(), "p.png", b"z", "png").await;
        // 视频已有时长 → 不补
        let filled = insert_asset(&fx.db, fx.dir.path(), "done.mp4", b"w", "mp4").await;
        sqlx::query("UPDATE assets SET duration_ms = 1000 WHERE id = ?")
            .bind(&filled)
            .execute(fx.db.pool())
            .await
            .unwrap();
        // 已删除的素材 → 不补
        let gone = insert_asset(&fx.db, fx.dir.path(), "gone.mp4", b"g", "mp4").await;
        sqlx::query("UPDATE assets SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = ?")
            .bind(&gone)
            .execute(fx.db.pool())
            .await
            .unwrap();

        let count = enqueue_metadata_backfill(&fx.db, 200).await.unwrap();
        assert_eq!(count, 2);

        let mut queued: Vec<String> = sqlx::query_as::<_, (String,)>(
            "SELECT asset_id FROM analysis_jobs WHERE job_type = ? ORDER BY asset_id",
        )
        .bind(JOB_THUMBNAIL)
        .fetch_all(fx.db.pool())
        .await
        .unwrap()
        .into_iter()
        .map(|(id,)| id)
        .collect();
        queued.sort();
        let mut expected = vec![video, audio];
        expected.sort();
        assert_eq!(queued, expected);
    }

    #[tokio::test]
    async fn metadata_backfill_skips_active_jobs_but_retries_failed_ones() {
        let fx = fixture().await;
        let running = insert_asset(&fx.db, fx.dir.path(), "run.mp4", b"a", "mp4").await;
        let failed = insert_asset(&fx.db, fx.dir.path(), "bad.mp4", b"b", "mp4").await;
        let now = now_rfc3339();

        // 已有活跃任务 → 不重复入队
        sqlx::query(
            "INSERT INTO analysis_jobs (id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES (?, ?, ?, 'running', 0, 0, ?)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&running)
        .bind(JOB_THUMBNAIL)
        .bind(&now)
        .execute(fx.db.pool())
        .await
        .unwrap();

        // 历史失败任务 → 允许重试（用户可能是事后才装 ffmpeg）
        sqlx::query(
            "INSERT INTO analysis_jobs (id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES (?, ?, ?, 'failed', 0, 3, ?)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&failed)
        .bind(JOB_THUMBNAIL)
        .bind(&now)
        .execute(fx.db.pool())
        .await
        .unwrap();

        let count = enqueue_metadata_backfill(&fx.db, 200).await.unwrap();
        assert_eq!(count, 1, "只有 failed 的那条要被重新排队");

        let (asset_id, state): (String, String) = sqlx::query_as(
            "SELECT asset_id, state FROM analysis_jobs
             WHERE asset_id = ? AND state = 'pending'",
        )
        .bind(&failed)
        .fetch_one(fx.db.pool())
        .await
        .unwrap();
        assert_eq!(asset_id, failed);
        assert_eq!(state, "pending");
    }
}
