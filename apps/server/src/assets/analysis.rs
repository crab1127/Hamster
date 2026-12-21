//! 持久化分析任务队列 + worker。
//!
//! 队列就是 `analysis_jobs` 表：进程重启后未完成任务继续跑，不需要额外中间件。
//! 调度策略：
//! - `sem_total(16)` 限制在途任务总数，**先拿许可再取任务**，避免一次把 pending 全标 running；
//! - `sem_image(8)` / `sem_video(2)` / `sem_hash(4)` 按任务类型限并发，视频抽帧太吃 CPU；
//! - 失败重试把 `priority` 减 1，让同素材的其他任务先跑；达到 `max_attempts` 落 `failed`。

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use hdm_api_contract::NotificationKind;
use tokio::sync::{broadcast, OwnedSemaphorePermit, Semaphore};

use crate::{db::Db, utils::now_rfc3339};

use super::{
    asr::{self, AsrEngine},
    color,
    embed::{self, ClipService, EncodePathPending, JOB_EMBED},
    events::{AnalysisDonePayload, AnalysisFailedPayload, SseEvent},
    hash,
    models::JobRow,
    notifications::NotificationHub,
    probe, subtitle,
    text_embed::{reenqueue_if_described, TextEmbedService, JOB_EMBED_TEXT, STALE_DESCRIPTION},
    thumbnail,
};

pub use super::asr::JOB_TRANSCRIBE;

pub const JOB_THUMBNAIL: &str = "thumbnail";
pub const JOB_HASH_FULL: &str = "hash_full";
pub const JOB_COLOR: &str = "color";

/// 任务 / 通知展示用的中文名。
pub fn job_type_label(job_type: &str) -> &str {
    match job_type {
        JOB_THUMBNAIL => "缩略图",
        JOB_COLOR => "主色提取",
        JOB_HASH_FULL => "完整哈希",
        JOB_EMBED => "图像向量",
        JOB_EMBED_TEXT => "文本向量",
        JOB_TRANSCRIBE => "语音转写",
        other => other,
    }
}

/// 入队到全局库。依赖 `idx_jobs_active_unique`（同库同素材同类型只允许一个活跃任务）。
pub async fn enqueue_job(
    global: &Db,
    library_id: &str,
    asset_id: &str,
    job_type: &str,
    priority: i32,
) -> anyhow::Result<()> {
    let id = uuid::Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let library_id = library_id.to_string();
    let asset_id = asset_id.to_string();
    let job_type = job_type.to_string();

    global
        .write(move |pool| async move {
            sqlx::query(
                "INSERT OR IGNORE INTO analysis_jobs
                     (id, library_id, asset_id, job_type, state, priority, attempts, created_at)
                 VALUES (?, ?, ?, ?, 'pending', ?, 0, ?)",
            )
            .bind(&id)
            .bind(&library_id)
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

/// 删除某素材在指定库下仍活跃的分析任务（软删 / 批量删用）。
pub async fn delete_active_jobs_for_asset(
    global: &Db,
    library_id: &str,
    asset_id: &str,
) -> anyhow::Result<u64> {
    let library_id = library_id.to_string();
    let asset_id = asset_id.to_string();
    global
        .write(move |pool| async move {
            let result = sqlx::query(
                "DELETE FROM analysis_jobs
                 WHERE library_id = ? AND asset_id = ?
                   AND state IN ('pending', 'running')",
            )
            .bind(&library_id)
            .bind(&asset_id)
            .execute(&pool)
            .await?;
            Ok(result.rows_affected())
        })
        .await
}

/// 彻底删除某素材在指定库下的全部分析任务。
pub async fn delete_all_jobs_for_asset(
    global: &Db,
    library_id: &str,
    asset_id: &str,
) -> anyhow::Result<u64> {
    let library_id = library_id.to_string();
    let asset_id = asset_id.to_string();
    global
        .write(move |pool| async move {
            let result =
                sqlx::query("DELETE FROM analysis_jobs WHERE library_id = ? AND asset_id = ?")
                    .bind(&library_id)
                    .bind(&asset_id)
                    .execute(&pool)
                    .await?;
            Ok(result.rows_affected())
        })
        .await
}

/// 批量删除多条素材的活跃分析任务。
pub async fn delete_active_jobs_for_assets(
    global: &Db,
    library_id: &str,
    asset_ids: &[String],
) -> anyhow::Result<u64> {
    if asset_ids.is_empty() {
        return Ok(0);
    }
    let library_id = library_id.to_string();
    let asset_ids = asset_ids.to_vec();
    global
        .write(move |pool| async move {
            let mut total = 0u64;
            for asset_id in asset_ids {
                let result = sqlx::query(
                    "DELETE FROM analysis_jobs
                     WHERE library_id = ? AND asset_id = ?
                       AND state IN ('pending', 'running')",
                )
                .bind(&library_id)
                .bind(&asset_id)
                .execute(&pool)
                .await?;
                total += result.rows_affected();
            }
            Ok(total)
        })
        .await
}

/// 读转写偏好（`asr.language` / `asr.threads`）。
///
/// 默认值与 `settings_api` 注册表保持一致；读失败或值损坏时退回默认，
/// 不让一条脏 KV 把转写整条链路堵死（设置页才是校验入口）。
async fn read_asr_options(global: &Db) -> asr::TranscribeOptions {
    use sqlx::Row;

    let mut options = asr::TranscribeOptions::default();
    let Ok(rows) = sqlx::query(
        "SELECT key, value FROM app_settings WHERE key IN ('asr.language', 'asr.threads')",
    )
    .fetch_all(global.pool())
    .await
    else {
        return options;
    };
    for row in rows {
        let Ok(key): Result<String, _> = row.try_get("key") else {
            continue;
        };
        let Ok(value): Result<String, _> = row.try_get("value") else {
            continue;
        };
        match key.as_str() {
            "asr.language" if !value.is_empty() => options.lang = value,
            "asr.threads" => {
                if let Ok(threads) = value.parse::<u32>() {
                    options.threads = threads;
                }
            }
            _ => {}
        }
    }
    options
}

/// 最近一次转写任务的状态（前端按钮轮询用）。
pub async fn transcribe_status(
    global: &Db,
    library_id: &str,
    asset_id: &str,
) -> anyhow::Result<hdm_api_contract::TranscribeStatusDTO> {
    type StatusRow = (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let row: Option<StatusRow> = sqlx::query_as(
        "SELECT id, state, error_message, started_at, finished_at
             FROM analysis_jobs
             WHERE library_id = ? AND asset_id = ? AND job_type = ?
             ORDER BY created_at DESC LIMIT 1",
    )
    .bind(library_id)
    .bind(asset_id)
    .bind(JOB_TRANSCRIBE)
    .fetch_optional(global.pool())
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
    pub library_id: String,
    pub asset_id: String,
    pub job_type: String,
    pub state: String,
    pub attempts: i64,
    pub max_attempts: i64,
    pub error_message: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    /// 跨库无法 JOIN assets；调用方可按需补展示名。
    pub file_name: Option<String>,
}

/// 列出还在队列里、或失败待处理的分析任务。
///
/// 三个约束必须遵守：
/// 1. `analysis_jobs` **没有 `updated_at` 列**，排序只能用 `created_at`；
/// 2. completed 行会随使用无限累积，所以只取三种状态并**强制 `LIMIT`**；
/// 3. 排序是「运行中 → 失败 → 排队」：`failed` 必须排在 `pending` 前面，
///    否则几千条排队任务会把失败任务挤出 `LIMIT` 窗口，用户根本看不到。
pub async fn list_active_jobs(global: &Db, limit: i64) -> anyhow::Result<Vec<ActiveJobRow>> {
    let rows = sqlx::query_as::<_, ActiveJobRow>(
        "SELECT id, library_id, asset_id, job_type, state, attempts, max_attempts,
                error_message, created_at, started_at,
                NULL AS file_name
         FROM analysis_jobs
         WHERE state IN ('pending', 'running', 'failed')
         ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,
                  created_at ASC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(global.pool())
    .await?;
    Ok(rows)
}

/// 按 `job_type + state` 统计活跃任务数量。
///
/// 分组摘要要的是真实总数，不能拿 `list_active_jobs` 的结果算（那个被 `LIMIT` 截过）。
pub async fn count_active_jobs(global: &Db) -> anyhow::Result<Vec<(String, String, i64)>> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT job_type, state, COUNT(*)
         FROM analysis_jobs
         WHERE state IN ('pending', 'running', 'failed')
         GROUP BY job_type, state",
    )
    .fetch_all(global.pool())
    .await?;
    Ok(rows)
}

/// 取消一条分析任务，只对 `pending` / `running` 生效。
///
/// 正在跑的那次不会被打断（没有 per-job 的 CancellationToken），但
/// `mark_done` / `handle_failure` 的 UPDATE 都带了 `state = 'running'` 条件，
/// 所以跑完后**不会把 cancelled 覆盖回 done**，状态机不会倒退。
pub async fn cancel_job(global: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_string();
    global
        .write(move |pool| async move {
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
pub async fn retry_job(global: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_string();
    global
        .write(move |pool| async move {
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
pub async fn recover_stale_jobs(global: &Db) -> anyhow::Result<u64> {
    let now = now_rfc3339();
    global
        .write(move |pool| async move {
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

/// 历史素材元数据回填（D-062）：把「视频/音频但 `duration_ms` 为空」的素材重新入队
/// `thumbnail`。
///
/// 为什么不写迁移：SQLite 解不了媒体，回填必须发生在运行期且能重试。
/// 代价很小——缩略图文件已存在时 `is_reusable` 直接复用，只多一次 `ffmpeg -i` 探测。
///
/// 只跳过 `pending` / `running`：`done` 恰恰是本轮要修的存量（修复前跑的缩略图任务
/// 就是 `done` 但 `duration_ms` 仍为 NULL），而 `failed` 允许重试——用户可能是事后
/// 才在设置页装上 ffmpeg。
pub async fn enqueue_metadata_backfill(
    library: &Db,
    global: &Db,
    library_id: &str,
    limit: i64,
) -> anyhow::Result<u64> {
    if limit <= 0 {
        return Ok(0);
    }

    // 活跃任务在全局库，无法与 assets 同库 EXISTS；先取候选再过滤。
    let sql = format!(
        "SELECT a.id FROM assets a
         WHERE a.deleted_at IS NULL
           AND a.duration_ms IS NULL
           AND a.extension IN ({})
         ORDER BY a.created_at ASC
         LIMIT ?",
        thumbnail::av_extension_sql_list()
    );

    let candidates: Vec<(String,)> = sqlx::query_as(&sql)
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
        .bind(JOB_THUMBNAIL)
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
                     VALUES (?, ?, ?, ?, 'pending', 4, 0, ?)",
                )
                .bind(uuid::Uuid::now_v7().to_string())
                .bind(&library_id)
                .bind(&asset_id)
                .bind(JOB_THUMBNAIL)
                .bind(&now)
                .execute(&pool)
                .await?;
            }
            Ok(())
        })
        .await?;

    tracing::info!(
        count,
        "存量音视频缺少时长，已补入缩略图任务（顺带探测元数据）"
    );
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

/// 全进程共享的并发上限与功能开关（迭代 42 / D-093，阶段 3 接入设置）。
///
/// 进程内只有一个 AnalysisWorker，但 ffmpeg / ONNX / whisper 都是吃满 CPU 的活：
/// 上限由进程统一持有。7 个闸门 + 4 个开关都支持**热更新**：
/// - 闸门通过 `add_permits` / `forget_permits` 调整，正在跑的任务不打断；
/// - 开关是 AtomicBool，worker 取任务时读取——被关掉的类型保持 pending，
///   重新开启后自动接着跑，既不作废也不忙循环；
/// - 完整哈希（去重必需）恒开，没有开关。
pub struct WorkerLimits {
    total: Arc<Semaphore>,
    image: Arc<Semaphore>,
    video: Arc<Semaphore>,
    hash: Arc<Semaphore>,
    embed: Arc<Semaphore>,
    text: Arc<Semaphore>,
    asr: Arc<Semaphore>,
    /// 各闸门当前许可数，与 semaphore 保持一致。热更新时算差值。
    state: Mutex<LimitState>,
    /// 功能开关：worker 每次取任务时读，PATCH / 启动时写。
    toggles: AnalysisToggles,
}

/// 七个并发闸门。`as usize` 直接用作 `LimitState` 的数组下标，顺序不可乱改。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Gate {
    Total = 0,
    Image,
    Video,
    Hash,
    Embed,
    Text,
    Asr,
}

const GATE_SLOTS: usize = 7;

#[derive(Debug, Clone, Copy)]
struct LimitState {
    /// 各闸门当前生效上限（= semaphore 应有的许可数）。
    limit: [usize; GATE_SLOTS],
    /// 已记进 `limit`、但 semaphore 上还没真正减掉的许可数。
    ///
    /// 调低上限时若有任务正借着一批许可，`forget_permits` 只能收回「可用」的那些，
    /// 差额原先直接丢掉 → 实际并发停在旧值，且下次调高时 `add_permits` 会double，
    /// 越调越大。这里把差额记账，由 `consume_debt` 在后续 acquire 成功时逐个作废。
    debt: [usize; GATE_SLOTS],
}

impl Default for LimitState {
    fn default() -> Self {
        Self {
            // 顺序与 `Gate` 一致：Total / Image / Video / Hash / Embed / Text / Asr。
            limit: [
                16, // 在途总数
                8,  // 图片：缩略图 / 抽色
                2,  // 视频 / 音频抽帧最重
                4,  // 完整哈希
                1,  // ONNX Session 互斥
                2,  // 文本编码比图像便宜
                1,  // whisper 多线程 + ffmpeg 很吃 CPU
            ],
            debt: [0; GATE_SLOTS],
        }
    }
}

#[derive(Debug)]
struct AnalysisToggles {
    thumbnail: AtomicBool,
    color: AtomicBool,
    embed: AtomicBool,
    asr: AtomicBool,
}

impl Default for WorkerLimits {
    fn default() -> Self {
        let state = LimitState::default();
        Self {
            total: Arc::new(Semaphore::new(state.limit[Gate::Total as usize])),
            image: Arc::new(Semaphore::new(state.limit[Gate::Image as usize])),
            video: Arc::new(Semaphore::new(state.limit[Gate::Video as usize])),
            hash: Arc::new(Semaphore::new(state.limit[Gate::Hash as usize])),
            embed: Arc::new(Semaphore::new(state.limit[Gate::Embed as usize])),
            text: Arc::new(Semaphore::new(state.limit[Gate::Text as usize])),
            asr: Arc::new(Semaphore::new(state.limit[Gate::Asr as usize])),
            state: Mutex::new(state),
            // 四个开关默认全开，与设置注册表默认值一致。
            toggles: AnalysisToggles {
                thumbnail: AtomicBool::new(true),
                color: AtomicBool::new(true),
                embed: AtomicBool::new(true),
                asr: AtomicBool::new(true),
            },
        }
    }
}

/// 任务类型对应的功能开关 key。`hash_full` 不在其中（去重必需，恒开）。
fn toggle_key_for_job(job_type: &str) -> Option<&'static str> {
    match job_type {
        JOB_THUMBNAIL => Some("analysis.thumbnail_enabled"),
        JOB_COLOR => Some("analysis.color_enabled"),
        JOB_EMBED | JOB_EMBED_TEXT | subtitle::JOB_EMBED_SUBTITLE => Some("analysis.embed_enabled"),
        JOB_TRANSCRIBE => Some("analysis.asr_enabled"),
        _ => None,
    }
}

/// 闸门 key → 可调范围。与 `settings_api.rs` 的 `UInt` 约束一致（两处必须同步）。
fn limit_range(key: &str) -> Option<(u32, u32)> {
    Some(match key {
        "analysis.max_total" => (1, 64),
        "analysis.max_image" => (1, 64),
        "analysis.max_video" => (1, 16),
        "analysis.max_hash" => (1, 32),
        "analysis.max_embed" => (1, 8),
        "analysis.max_text" => (1, 16),
        "analysis.max_asr" => (1, 8),
        _ => return None,
    })
}

/// 设置 key → 闸门。与 `limit_range` 一一对应。
fn gate_for_key(key: &str) -> Option<Gate> {
    Some(match key {
        "analysis.max_total" => Gate::Total,
        "analysis.max_image" => Gate::Image,
        "analysis.max_video" => Gate::Video,
        "analysis.max_hash" => Gate::Hash,
        "analysis.max_embed" => Gate::Embed,
        "analysis.max_text" => Gate::Text,
        "analysis.max_asr" => Gate::Asr,
        _ => return None,
    })
}

impl WorkerLimits {
    /// 该类任务当前是否启用；没挂开关的类型恒启用。
    pub fn job_enabled(&self, job_type: &str) -> bool {
        let Some(key) = toggle_key_for_job(job_type) else {
            return true;
        };
        self.toggle_enabled(key)
    }

    fn toggle_enabled(&self, key: &str) -> bool {
        match key {
            "analysis.thumbnail_enabled" => self.toggles.thumbnail.load(Ordering::Relaxed),
            "analysis.color_enabled" => self.toggles.color.load(Ordering::Relaxed),
            "analysis.embed_enabled" => self.toggles.embed.load(Ordering::Relaxed),
            "analysis.asr_enabled" => self.toggles.asr.load(Ordering::Relaxed),
            _ => true,
        }
    }

    fn set_toggle(&self, key: &str, on: bool) {
        match key {
            "analysis.thumbnail_enabled" => self.toggles.thumbnail.store(on, Ordering::Relaxed),
            "analysis.color_enabled" => self.toggles.color.store(on, Ordering::Relaxed),
            "analysis.embed_enabled" => self.toggles.embed.store(on, Ordering::Relaxed),
            "analysis.asr_enabled" => self.toggles.asr.store(on, Ordering::Relaxed),
            _ => {}
        }
    }

    /// 闸门对应的 semaphore。
    fn sem(&self, gate: Gate) -> &Arc<Semaphore> {
        match gate {
            Gate::Total => &self.total,
            Gate::Image => &self.image,
            Gate::Video => &self.video,
            Gate::Hash => &self.hash,
            Gate::Embed => &self.embed,
            Gate::Text => &self.text,
            Gate::Asr => &self.asr,
        }
    }

    /// 调整一个闸门的上限。
    ///
    /// 调高：先把调低时遗留的欠账抵掉，再补真正缺的许可——否则每次「调低再调高」
    /// 都会凭空多出一批许可，越调越大。
    /// 调低：`forget_permits` 只收得回「当前可用」的许可，借出去的那些收不回来，
    /// 差额记进 `debt`，由 [`Self::consume_debt`] 在后续 acquire 中逐个作废。
    fn adjust_gate(&self, gate: Gate, next: u32, min: u32, max: u32) {
        let next = next.clamp(min, max) as usize;
        let slot = gate as usize;
        let mut state = self.state.lock().expect("analysis limits poisoned");
        let current = state.limit[slot];
        if current == next {
            return;
        }
        let sem = self.sem(gate);
        if next > current {
            let grow = next - current;
            let offset = state.debt[slot].min(grow);
            state.debt[slot] -= offset;
            let add = grow - offset;
            if add > 0 {
                sem.add_permits(add);
            }
        } else {
            let shrink = current - next;
            let removed = sem.forget_permits(shrink);
            state.debt[slot] += shrink - removed;
        }
        state.limit[slot] = next;
    }

    /// 取闸门许可，优先偿还调低上限留下的欠账：拿到就作废，直到债务清零。
    ///
    /// 「作废刚拿到的许可」等价于「这次不多放一个任务进来」，等借出去的任务
    /// 自然结束后，实际并发就收敛到新上限——既不打断在跑的任务，也不会停在旧值。
    async fn acquire_gate(&self, gate: Gate) -> Option<OwnedSemaphorePermit> {
        loop {
            let permit = self.sem(gate).clone().acquire_owned().await.ok()?;
            if !self.consume_debt(gate) {
                return Some(permit);
            }
            permit.forget();
        }
    }

    /// 若有欠账则扣掉一个并返回 true（调用方负责作废刚取到的许可）。
    fn consume_debt(&self, gate: Gate) -> bool {
        let mut state = self.state.lock().expect("analysis limits poisoned");
        let slot = gate as usize;
        if state.debt[slot] == 0 {
            return false;
        }
        state.debt[slot] -= 1;
        true
    }

    /// 当前生效上限（测试与诊断用）。
    #[cfg(test)]
    fn limit_of(&self, gate: Gate) -> usize {
        self.state.lock().expect("analysis limits poisoned").limit[gate as usize]
    }

    /// 尚未偿还的欠账数（测试用）。
    #[cfg(test)]
    fn debt_of(&self, gate: Gate) -> usize {
        self.state.lock().expect("analysis limits poisoned").debt[gate as usize]
    }

    /// 应用一个 `analysis.*` 设置值（已由调用方规范化：空串=恢复默认）。
    /// 未知 key 静默忽略——注册表是权威，这里只认自己关心的键。
    pub fn apply_setting(&self, key: &str, value: &str) {
        if key.ends_with("_enabled") {
            self.set_toggle(key, value == "true");
            return;
        }
        let (Some((min, max)), Some(gate)) = (limit_range(key), gate_for_key(key)) else {
            return;
        };
        let Ok(next) = value.parse::<u32>() else {
            return;
        };
        self.adjust_gate(gate, next, min, max);
    }

    /// 批量应用（PATCH 后调；传入已规范化的 analysis.* 生效值）。
    pub fn apply_all(&self, values: &HashMap<String, String>) {
        for (key, value) in values {
            self.apply_setting(key, value);
        }
    }

    /// 启动时从全局库读回 `analysis.*` 覆盖值并应用。读失败不致命，用默认继续。
    pub async fn apply_stored(&self, global: &Db) {
        let rows = sqlx::query("SELECT key, value FROM app_settings WHERE key LIKE 'analysis.%'")
            .fetch_all(global.pool())
            .await;
        let Ok(rows) = rows else {
            tracing::warn!("读取分析设置失败，沿用默认并发与开关");
            return;
        };
        use sqlx::Row;
        for row in rows {
            let key: String = row.get("key");
            let value: String = row.get("value");
            if value.is_empty() {
                continue;
            }
            self.apply_setting(&key, &value);
        }
    }
}

pub struct AnalysisWorker {
    /// 全局库：任务队列。
    global: Db,
    /// 并发闸门与功能开关（设置热更新的落点，取任务时读开关）。
    limits: Arc<WorkerLimits>,
    /// 按 job.library_id 解析库内连接与路径。
    registry: Arc<crate::LibraryRegistry>,
    /// ffmpeg 在每次任务执行时解析（D-060）：设置页装完立刻生效，不用重启。
    tools: Arc<model_runtime::ToolManager>,
    events: broadcast::Sender<SseEvent>,
    notifications: Arc<NotificationHub>,
    clip: Arc<ClipService>,
    text: Arc<TextEmbedService>,
    /// 总闸门的快捷句柄（分类闸门统一走 `limits.acquire_gate`）。
    sem_total: Arc<Semaphore>,
    stopped: AtomicBool,
}

impl AnalysisWorker {
    pub fn new(
        global: Db,
        registry: Arc<crate::LibraryRegistry>,
        tools: Arc<model_runtime::ToolManager>,
        events: broadcast::Sender<SseEvent>,
        notifications: Arc<NotificationHub>,
        clip: Arc<ClipService>,
        text: Arc<TextEmbedService>,
        limits: Arc<WorkerLimits>,
    ) -> Self {
        Self {
            global,
            limits: Arc::clone(&limits),
            registry,
            tools,
            events,
            notifications,
            clip,
            text,
            sem_total: Arc::clone(&limits.total),
            stopped: AtomicBool::new(false),
        }
    }

    /// 取总闸门许可，并优先偿还调低上限留下的欠账。
    ///
    /// 不复用 `acquire_gate`：这里必须能被 shutdown 打断，否则关停时 worker
    /// 会卡在等许可上。
    async fn acquire_total(
        &self,
        shutdown: &tokio_util::sync::CancellationToken,
    ) -> Option<OwnedSemaphorePermit> {
        loop {
            let permit = tokio::select! {
                biased;
                _ = shutdown.cancelled() => return None,
                permit = self.sem_total.clone().acquire_owned() => permit.ok()?,
            };
            if !self.limits.consume_debt(Gate::Total) {
                return Some(permit);
            }
            // 拿到就作废：相当于这次不放任务进来，等借出的任务跑完自然收敛。
            permit.forget();
        }
    }

    async fn resolve_library(
        &self,
        library_id: &str,
    ) -> Result<Arc<crate::LibraryContext>, JobFailure> {
        match self.registry.resolve(library_id).await {
            Ok(ctx) => Ok(ctx),
            Err(crate::library_ctx::LibraryResolveError::NotFound) => Err(JobFailure::Fatal(
                format!("目标库不存在或未打开: {library_id}"),
            )),
            Err(crate::library_ctx::LibraryResolveError::Unavailable(error)) => Err(
                JobFailure::Fatal(format!("目标库无法打开: {library_id}: {error:#}")),
            ),
        }
    }

    /// 调度循环：进程内只启一个。`shutdown` 触发后不再取新任务，在途任务允许跑完。
    pub async fn run(self: Arc<Self>, shutdown: tokio_util::sync::CancellationToken) {
        loop {
            if shutdown.is_cancelled() || self.stopped.load(Ordering::Relaxed) {
                break;
            }

            // 先拿总许可再取任务：取任务就会把状态改成 running，没许可时不能提前占坑。
            // `acquire_total` 会在拿到许可后先偿还调低上限留下的欠账。
            let Some(permit) = self.acquire_total(&shutdown).await else {
                break;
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

        // 被功能开关关掉的类型不取：任务留在 pending，重开后自动接着跑。
        // job_type 全是内部常量（见 toggle_key_for_job），拼进 NOT IN 无注入风险；
        // 全部关掉时直接返回 None，调度循环会休眠等下一个 tick，不忙循环。
        const ALL_JOBS: &[&str] = &[
            JOB_THUMBNAIL,
            JOB_COLOR,
            JOB_HASH_FULL,
            JOB_EMBED,
            JOB_EMBED_TEXT,
            JOB_TRANSCRIBE,
            subtitle::JOB_EMBED_SUBTITLE,
        ];
        let disabled: Vec<&str> = ALL_JOBS
            .iter()
            .copied()
            .filter(|job| !self.limits.job_enabled(job))
            .collect();
        if disabled.len() == ALL_JOBS.len() {
            return Ok(None);
        }
        let excluded = if disabled.is_empty() {
            String::new()
        } else {
            let list = disabled
                .iter()
                .map(|job| format!("'{job}'"))
                .collect::<Vec<_>>()
                .join(", ");
            format!(" AND job_type NOT IN ({list})")
        };
        let sql = format!(
            "UPDATE analysis_jobs
             SET state = 'running', started_at = ?
             WHERE id = (
                 SELECT id FROM analysis_jobs
                 WHERE state = 'pending'{excluded}
                 ORDER BY priority DESC, created_at ASC
                 LIMIT 1
             )
             RETURNING id, library_id, asset_id, job_type, state, priority, attempts, max_attempts,
                       error_message, result_json, created_at, started_at, finished_at"
        );
        let job = sqlx::query_as::<_, JobRow>(&sql)
            .bind(&now)
            .fetch_optional(self.global.pool())
            .await?;
        Ok(job)
    }

    async fn execute_job(self: Arc<Self>, job: JobRow, _permit: tokio::sync::OwnedSemaphorePermit) {
        let lib = match self.resolve_library(&job.library_id).await {
            Ok(lib) => lib,
            Err(failure) => {
                self.handle_failure(&job, failure).await;
                return;
            }
        };

        let result = match job.job_type.as_str() {
            JOB_THUMBNAIL => self.run_thumbnail(&job, &lib).await,
            JOB_HASH_FULL => self.run_hash_full(&job, &lib).await,
            JOB_COLOR => self.run_color(&job, &lib).await,
            JOB_EMBED => self.run_embed(&job, &lib).await,
            JOB_EMBED_TEXT => self.run_embed_text(&job, &lib).await,
            JOB_TRANSCRIBE => self.run_transcribe(&job, &lib).await,
            subtitle::JOB_EMBED_SUBTITLE => self.run_embed_subtitle(&job, &lib).await,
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
                    self.maybe_enqueue_embed_after_thumbnail(&job, &lib).await;
                }
                // 编码期间描述又变了：旧任务已 done（唯一活跃索引释放），补一次新任务。
                if stale {
                    reenqueue_if_described(&lib.db, &self.global, &job.library_id, &job.asset_id)
                        .await;
                }
            }
            Err(failure) => self.handle_failure(&job, failure).await,
        }
    }

    async fn run_thumbnail(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        let asset = super::db::get_asset(&lib.db, &job.asset_id)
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
                self.limits.acquire_gate(Gate::Video).await
            }
            _ => self.limits.acquire_gate(Gate::Image).await,
        }
        .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        // 缩略图落点按 storage_mode 分流（迭代 47）：
        // - managed 素材独占 {库根}/assets/{id}/ 文件夹（父目录名 == id）时，
        //   把 __preview.webp 写进素材同目录，做到「素材与缩略图同目录」；
        // - reference 素材文件在库外、或旧数据的月份目录/截图下载目录，父目录名
        //   不等于 id，一律写进库内 thumbnails/{id}/，避免污染源目录与多素材撞名。
        let in_own_dir = asset.storage_mode == "managed"
            && source
                .parent()
                .and_then(|parent| parent.file_name())
                .map(|name| name == asset.id.as_str())
                .unwrap_or(false);
        let preview_dir = if in_own_dir {
            lib.config.assets_dir()
        } else {
            lib.config.thumbnails_dir()
        };

        let ffmpeg = self.tools.executable(model_runtime::ToolId::Ffmpeg);
        let set = thumbnail::generate_all(
            &asset.id,
            &source,
            asset.extension.as_deref(),
            &preview_dir,
            ffmpeg.clone(),
        )
        .await?;

        thumbnail::persist(&lib.db, &asset.id, &set)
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
                        if let Err(error) = probe::persist(&lib.db, &asset.id, &media).await {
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

        // 迭代 46：单张预览图，结果 JSON 里保留 `sizes` 数组形态兼容旧读取方，但只有一项。
        let sizes = vec![serde_json::json!({
            "size": "preview",
            "width": set.width,
            "height": set.height,
        })];

        Ok(serde_json::json!({ "sizes": sizes, "probe": probed }))
    }

    async fn run_hash_full(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        let _type_permit = self
            .limits
            .acquire_gate(Gate::Hash)
            .await
            .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let asset = super::db::get_asset(&lib.db, &job.asset_id)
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
        lib.db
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
    async fn run_color(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        let asset = super::db::get_asset(&lib.db, &job.asset_id)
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
            .limits
            .acquire_gate(Gate::Image)
            .await
            .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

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
        let hsv = color::hex_to_hsv(&dominant_value);
        lib.db
            .write(move |pool| async move {
                sqlx::query(
                    "UPDATE assets
                     SET color_dominant = ?, color_palette = ?,
                         color_h = ?, color_s = ?, color_v = ?,
                         updated_at = ?
                     WHERE id = ?",
                )
                .bind(&dominant_value)
                .bind(&palette_json)
                .bind(hsv.map(|v| v.h))
                .bind(hsv.map(|v| v.s))
                .bind(hsv.map(|v| v.v))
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

    async fn run_embed(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        if !self.clip.is_clip_enabled() {
            return Ok(serde_json::json!({ "skipped": "clip_disabled" }));
        }

        let asset = super::db::get_asset(&lib.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        if !embed::is_embeddable_extension(asset.extension.as_deref()) {
            return Ok(serde_json::json!({ "skipped": "unsupported" }));
        }

        let path = match embed::resolve_encode_path(
            &lib.db,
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
            .limits
            .acquire_gate(Gate::Embed)
            .await
            .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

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

        embed::upsert_embedding(&lib.db, &job.asset_id, &model_id, dim as i64, &embedding)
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
    async fn run_embed_text(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        if !self.text.is_enabled() {
            return Ok(serde_json::json!({ "skipped": "text_model_disabled" }));
        }
        let model_id = self
            .text
            .enabled_model_id()
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("embedding_text 模型未启用".into()))?;

        let asset = super::db::get_asset(&lib.db, &job.asset_id)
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
            embed::delete_embedding(&lib.db, &job.asset_id, &model_id)
                .await
                .map_err(|error| JobFailure::Retryable(error.to_string()))?;
            return Ok(serde_json::json!({ "skipped": "no_description" }));
        };

        let _permit = self
            .limits
            .acquire_gate(Gate::Text)
            .await
            .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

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

        embed::upsert_embedding(&lib.db, &job.asset_id, &model_id, dim as i64, &embedding)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;

        // 编码期间描述可能又被改了：以库里最新值为准，不一致就删掉刚写的向量。
        let latest = super::db::get_asset(&lib.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;
        let current = latest
            .as_ref()
            .and_then(|row| row.description.as_deref())
            .map(str::trim);
        if current != Some(description.as_str()) {
            embed::delete_embedding(&lib.db, &job.asset_id, &model_id)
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
    async fn run_transcribe(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        let asset = super::db::get_asset(&lib.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("素材不存在或已删除".to_string()))?;

        let kind = thumbnail::media_kind(asset.extension.as_deref());
        if !matches!(
            kind,
            thumbnail::MediaKind::Video | thumbnail::MediaKind::Audio
        ) {
            return Err(JobFailure::Fatal("只有视频 / 音频可以转写".to_string()));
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
            .limits
            .acquire_gate(Gate::Asr)
            .await
            .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let work_dir = lib.config.asr_tmp_dir().join(&job.id);
        // 语言与线程每次现读：转写是分钟级任务，一次 KV 查询成本可忽略，
        // 换来「改设置立即生效」且不需要额外的热更新钩子。
        let options = read_asr_options(&self.global).await;
        let outcome = asr::transcribe(&engine, &source, &work_dir, &options).await;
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
            &lib.db,
            &self.global,
            &job.library_id,
            &lib.config.subtitles_dir(),
            &asset.id,
            &output.lang,
            "asr",
            &output.vtt,
        )
        .await;
        let _ = tokio::fs::remove_dir_all(&work_dir).await;
        let segments =
            ingested.map_err(|error| JobFailure::Fatal(format!("字幕入库失败: {error:#}")))?;

        Ok(serde_json::json!({
            "lang": output.lang,
            "segments": segments,
            "elapsed_secs": (output.elapsed_secs * 10.0).round() / 10.0,
        }))
    }

    /// 字幕窗口编码（D-069）：按 (asset_id, lang) 重建窗口并写向量。
    ///
    /// 文本模型没启用时直接 `skipped`：没有任何东西可检索，硬失败会让任务反复重试。
    async fn run_embed_subtitle(
        &self,
        job: &JobRow,
        lib: &crate::LibraryContext,
    ) -> Result<serde_json::Value, JobFailure> {
        if !self.text.is_enabled() {
            return Ok(serde_json::json!({ "skipped": "text_model_disabled" }));
        }
        let model_id = self
            .text
            .enabled_model_id()
            .map_err(|error| JobFailure::Retryable(error.to_string()))?
            .ok_or_else(|| JobFailure::Fatal("embedding_text 模型未启用".into()))?;

        let tracks = subtitle::list_tracks(&lib.db, &job.asset_id)
            .await
            .map_err(|error| JobFailure::Retryable(error.to_string()))?;
        if tracks.is_empty() {
            // 字幕被换过 / 删了：把旧窗口一并清掉，避免检索命中不存在的内容。
            let asset_id = job.asset_id.clone();
            self.global
                .write(move |pool| async move {
                    subtitle::remove_windows_in(&pool, &asset_id).await?;
                    Ok(())
                })
                .await
                .map_err(|error| JobFailure::Retryable(error.to_string()))?;
            return Ok(serde_json::json!({ "skipped": "no_subtitle" }));
        }

        let _permit = self
            .limits
            .acquire_gate(Gate::Text)
            .await
            .ok_or_else(|| JobFailure::Retryable("并发信号量已关闭".to_string()))?;

        let mut window_count = 0usize;
        for track in tracks {
            let Some(cues) = subtitle::read_cues(&subtitle::subtitle_path(
                &lib.config.subtitles_dir(),
                &job.asset_id,
                &track.lang,
            ))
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
            self.global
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

    async fn maybe_enqueue_embed_after_thumbnail(&self, job: &JobRow, lib: &crate::LibraryContext) {
        if !self.clip.is_clip_enabled() {
            return;
        }
        let Ok(Some(asset)) = super::db::get_asset(&lib.db, &job.asset_id).await else {
            return;
        };
        if !embed::is_embeddable_extension(asset.extension.as_deref()) {
            return;
        }
        if let Err(error) = enqueue_job(
            &self.global,
            &job.library_id,
            &job.asset_id,
            JOB_EMBED,
            embed::EMBED_PRIORITY,
        )
        .await
        {
            tracing::warn!(asset_id = %job.asset_id, %error, "缩略图完成后入队 embed 失败");
        }
    }

    async fn mark_done(&self, job: &JobRow, payload: serde_json::Value) {
        let now = now_rfc3339();
        let job_id = job.id.clone();
        let result_json = payload.to_string();
        let update = self
            .global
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
                library_id: job.library_id.clone(),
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
            .global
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
                library_id: job.library_id.clone(),
                asset_id: job.asset_id.clone(),
                job_type: job.job_type.clone(),
                error: message.clone(),
            }));

        // 只有最终失败才进通知：中途重试对用户没意义。
        if final_failure {
            let label = job_type_label(&job.job_type);
            self.notifications.push(
                NotificationKind::AnalysisFailed,
                format!("{label}失败"),
                message,
                job.library_id.clone(),
                job.asset_id.clone(),
            );
        }
    }
}

/// 只给测试用：直接跑一次任务，不启调度循环。
#[cfg(test)]
pub(crate) async fn run_job_once(worker: &AnalysisWorker, job: JobRow) {
    // 真实调度会先 claim（pending → running）。这里必须补齐这一步：`mark_done` 与
    // `handle_failure` 的 UPDATE 都带 `AND state = 'running'` 守卫（防止把已取消的任务
    // 改回去），没有 claim 的话状态会永远停在 pending。
    if job.state != "running" {
        let now = now_rfc3339();
        let job_id = job.id.clone();
        let claim = worker
            .global
            .write(move |pool| async move {
                sqlx::query(
                    "UPDATE analysis_jobs SET state = 'running', started_at = ?
                     WHERE id = ? AND state = 'pending'",
                )
                .bind(&now)
                .bind(&job_id)
                .execute(&pool)
                .await?;
                Ok(())
            })
            .await;
        if let Err(error) = claim {
            tracing::error!(job_id = %job.id, %error, "测试辅助 claim 任务失败");
        }
    }

    let lib = match worker.resolve_library(&job.library_id).await {
        Ok(lib) => lib,
        Err(failure) => {
            worker.handle_failure(&job, failure).await;
            return;
        }
    };

    let result = match job.job_type.as_str() {
        JOB_THUMBNAIL => worker.run_thumbnail(&job, &lib).await,
        JOB_HASH_FULL => worker.run_hash_full(&job, &lib).await,
        JOB_COLOR => worker.run_color(&job, &lib).await,
        JOB_EMBED => worker.run_embed(&job, &lib).await,
        JOB_EMBED_TEXT => worker.run_embed_text(&job, &lib).await,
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
                reenqueue_if_described(&lib.db, &worker.global, &job.library_id, &job.asset_id)
                    .await;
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
    use crate::test_support::{dual_db_with_registry, DualDb};

    struct Fixture {
        /// 库库：素材。
        db: Db,
        /// 全局库：任务队列。
        global: Db,
        library_id: String,
        dir: tempfile::TempDir,
        /// 素材文件落在库根下。
        library_root: std::path::PathBuf,
        worker: AnalysisWorker,
    }

    async fn fixture() -> Fixture {
        let (fx, registry, events) = dual_db_with_registry().await;
        let DualDb {
            dir,
            library,
            global,
            library_id,
            library_root,
            ..
        } = fx;
        let models = model_runtime::ModelManager::open(dir.path().join("models")).unwrap();
        let clip = Arc::new(super::super::embed::ClipService::new(Arc::new(models)));
        let text = Arc::new(super::super::text_embed::TextEmbedService::new(Arc::clone(
            clip.models(),
        )));
        // 开发机 PATH 里通常有 ffmpeg，关掉系统兜底才能测「缺 ffmpeg」的分支。
        let tools = Arc::new(
            model_runtime::ToolManager::new(dir.path().join("tools"), None)
                .with_system_lookup(false),
        );
        let notifications = Arc::new(crate::assets::notifications::NotificationHub::new(
            events.clone(),
        ));
        let worker = AnalysisWorker::new(
            global.clone(),
            registry,
            tools,
            events,
            notifications,
            clip,
            text,
            Arc::new(WorkerLimits::default()),
        );
        Fixture {
            db: library,
            global,
            library_id,
            dir,
            library_root,
            worker,
        }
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

    async fn insert_job(
        global: &Db,
        library_id: &str,
        asset_id: &str,
        job_type: &str,
        max_attempts: i64,
    ) -> JobRow {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO analysis_jobs
                 (id, library_id, asset_id, job_type, state, priority, attempts, max_attempts, created_at)
             VALUES (?, ?, ?, ?, 'pending', 10, 0, ?, ?)",
        )
        .bind(&id)
        .bind(library_id)
        .bind(asset_id)
        .bind(job_type)
        .bind(max_attempts)
        .bind(now_rfc3339())
        .execute(global.pool())
        .await
        .unwrap();

        fetch_job(global, &id).await
    }

    async fn fetch_job(global: &Db, id: &str) -> JobRow {
        sqlx::query_as::<_, JobRow>(
            "SELECT id, library_id, asset_id, job_type, state, priority, attempts, max_attempts,
                    error_message, result_json, created_at, started_at, finished_at
             FROM analysis_jobs WHERE id = ?",
        )
        .bind(id)
        .fetch_one(global.pool())
        .await
        .unwrap()
    }

    async fn job_state(global: &Db, id: &str) -> (String, i64, Option<String>, Option<String>) {
        sqlx::query_as(
            "SELECT state, attempts, finished_at, error_message FROM analysis_jobs WHERE id = ?",
        )
        .bind(id)
        .fetch_one(global.pool())
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn hash_full_job_updates_asset_hash() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "a.bin", b"hello", "png").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_HASH_FULL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, _) = job_state(&fx.global, &job.id).await;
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
        let asset_id = insert_asset(&fx.db, &fx.library_root, "b.png", b"x", "png").await;
        // 用真正没有 handler 的类型：color 在迭代 04 已实现。
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, "bogus_job", 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, error) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "failed");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
        assert!(error.unwrap().contains("未知任务类型"));
    }

    #[tokio::test]
    async fn broken_image_job_hits_terminal_failure() {
        let fx = fixture().await;
        // 内容是垃圾字节但扩展名是 png：image 解码失败。
        let asset_id = insert_asset(
            &fx.db,
            &fx.library_root,
            "broken.png",
            b"not-an-image",
            "png",
        )
        .await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 1).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, error) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "failed", "达到 max_attempts 必须落终态");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
        assert!(error.is_some());
    }

    #[tokio::test]
    async fn missing_ffmpeg_is_fatal_and_not_retried() {
        let fx = fixture().await;
        let asset_id =
            insert_asset(&fx.db, &fx.library_root, "clip.mp4", b"fake-video", "mp4").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, error) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "failed", "ffmpeg 缺失属于不可恢复，不该重试");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_some());
        assert!(error.unwrap().contains("ffmpeg"));
    }

    #[tokio::test]
    async fn image_thumbnail_job_writes_single_preview() {
        let fx = fixture().await;
        let mut png = Vec::new();
        {
            let image = image::RgbImage::from_pixel(320, 240, image::Rgb([1, 2, 3]));
            let mut cursor = std::io::Cursor::new(&mut png);
            image::DynamicImage::ImageRgb8(image)
                .write_to(&mut cursor, image::ImageFormat::Png)
                .unwrap();
        }
        let asset_id = insert_asset(&fx.db, &fx.library_root, "pic.png", &png, "png").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, _, _, error) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "done", "{error:?}");

        // 迭代 46：缩略图内联单张，路径以 __preview.webp 结尾。
        let path: Option<String> =
            sqlx::query_scalar("SELECT thumbnail_path FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        let path = path.expect("应写入内联缩略图路径");
        let expected = std::path::Path::new(&path)
            .parent()
            .map(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .flatten();
        assert_eq!(expected.as_deref(), Some(asset_id.as_str()), "{path}");
        assert!(path.ends_with("__preview.webp"), "{path}");
        assert!(std::path::Path::new(&path).is_file(), "缩略图文件应落盘");

        let (width, height): (Option<i64>, Option<i64>) =
            sqlx::query_as("SELECT width, height FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!((width, height), (Some(320), Some(240)));
    }

    /// 迭代 47：managed 素材独占 `assets/{id}/` 文件夹时，缩略图应落在素材同目录。
    #[tokio::test]
    async fn managed_thumbnail_lands_beside_asset() {
        let fx = fixture().await;
        let mut png = Vec::new();
        {
            let image = image::RgbImage::from_pixel(64, 48, image::Rgb([9, 8, 7]));
            let mut cursor = std::io::Cursor::new(&mut png);
            image::DynamicImage::ImageRgb8(image)
                .write_to(&mut cursor, image::ImageFormat::Png)
                .unwrap();
        }
        // 模拟 ingest_managed 的落点：{库根}/assets/{id}/pic.png，storage_mode=managed。
        let asset_id = uuid::Uuid::now_v7().to_string();
        let asset_dir = fx.library_root.join("assets").join(&asset_id);
        std::fs::create_dir_all(&asset_dir).unwrap();
        let source = asset_dir.join("pic.png");
        std::fs::write(&source, &png).unwrap();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, storage_mode, usage_status, created_at, updated_at)
             VALUES (?, ?, 'pic.png', 'png', ?, 'managed', 0, ?, ?)",
        )
        .bind(&asset_id)
        .bind(source.to_string_lossy().to_string())
        .bind(png.len() as i64)
        .bind(&now)
        .bind(&now)
        .execute(fx.db.pool())
        .await
        .unwrap();
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, _, _, error) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "done", "{error:?}");
        let path: Option<String> =
            sqlx::query_scalar("SELECT thumbnail_path FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        let path = path.expect("应写入内联缩略图路径");
        let thumb = std::path::Path::new(&path);
        assert_eq!(
            thumb.parent(),
            Some(asset_dir.as_path()),
            "缩略图应与素材同目录: {path}"
        );
        assert!(thumb.is_file(), "缩略图文件应落盘");
    }

    /// 直接插一条 `running`，模拟进程被杀时留在表里的行。
    async fn insert_running_job(
        global: &Db,
        library_id: &str,
        asset_id: &str,
        job_type: &str,
        attempts: i64,
        max_attempts: i64,
    ) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO analysis_jobs
                 (id, library_id, asset_id, job_type, state, priority, attempts, max_attempts, created_at, started_at)
             VALUES (?, ?, ?, ?, 'running', 10, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(library_id)
        .bind(asset_id)
        .bind(job_type)
        .bind(attempts)
        .bind(max_attempts)
        .bind(&now)
        .bind(&now)
        .execute(global.pool())
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn retryable_failure_requeues_with_lower_priority() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "u.png", b"x", "png").await;
        // 直接造一条 running（相当于已 claim），因为 handle_failure 只认 running 的行。
        let job_id =
            insert_running_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 0, 3).await;
        let job = fetch_job(&fx.global, &job_id).await;
        assert_eq!(job.priority, 10);

        fx.worker
            .handle_failure(&job, JobFailure::Retryable("临时失败".to_string()))
            .await;

        let (state, attempts, finished_at, error) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "pending", "还有重试次数应回队列而不是落终态");
        assert_eq!(attempts, 1);
        assert!(finished_at.is_none());
        assert_eq!(error.unwrap(), "临时失败");

        let priority: i32 = sqlx::query_scalar("SELECT priority FROM analysis_jobs WHERE id = ?")
            .bind(&job.id)
            .fetch_one(fx.global.pool())
            .await
            .unwrap();
        assert_eq!(priority, 9, "重试要降优先级，让同素材其他任务先跑");
    }

    #[tokio::test]
    async fn recover_stale_jobs_requeues_when_attempts_left() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "r.png", b"x", "png").await;
        let job_id =
            insert_running_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 0, 3).await;

        let affected = recover_stale_jobs(&fx.global).await.unwrap();
        assert_eq!(affected, 1);

        let (state, attempts, finished_at, error) = job_state(&fx.global, &job_id).await;
        assert_eq!(state, "pending", "还有重试次数就回队列");
        assert_eq!(attempts, 1, "中断也算一次尝试");
        assert!(finished_at.is_none());
        assert!(error.unwrap().contains("进程重启"));

        let started_at: Option<String> =
            sqlx::query_scalar("SELECT started_at FROM analysis_jobs WHERE id = ?")
                .bind(&job_id)
                .fetch_one(fx.global.pool())
                .await
                .unwrap();
        assert!(started_at.is_none(), "回收时必须清 started_at");
    }

    #[tokio::test]
    async fn recover_stale_jobs_fails_when_attempts_exhausted() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "s.png", b"x", "png").await;
        // attempts=2、max=3：再加一次就达到上限。
        let job_id =
            insert_running_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 2, 3).await;

        recover_stale_jobs(&fx.global).await.unwrap();

        let (state, attempts, finished_at, _) = job_state(&fx.global, &job_id).await;
        assert_eq!(state, "failed", "耗尽重试必须落终态，避免无限重启");
        assert_eq!(attempts, 3);
        assert!(finished_at.is_some());
    }

    #[tokio::test]
    async fn recover_stale_jobs_ignores_other_states() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "t.png", b"x", "png").await;
        let pending = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_HASH_FULL, 3).await;

        let affected = recover_stale_jobs(&fx.global).await.unwrap();
        assert_eq!(affected, 0);

        let (state, attempts, _, _) = job_state(&fx.global, &pending.id).await;
        assert_eq!(state, "pending");
        assert_eq!(attempts, 0);
    }

    #[tokio::test]
    async fn deleted_source_file_is_terminal_failure() {
        let fx = fixture().await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "c.png", b"x", "png").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_THUMBNAIL, 3).await;

        // 入队后源文件被删：重试也没用，应直接落终态。
        std::fs::remove_file(fx.library_root.join("c.png")).unwrap();
        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, finished_at, _) = job_state(&fx.global, &job.id).await;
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
        let asset_id = insert_asset(&fx.db, &fx.library_root, "n.png", b"x", "png").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_EMBED_TEXT, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, _, _) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "done", "模型没启用应算成功跳过，不能占着重试次数");
        assert_eq!(attempts, 0);
    }

    #[tokio::test]
    async fn embed_text_job_without_description_purges_vector() {
        let fx = fixture().await;
        enable_text_model(fx.dir.path(), "fake-bge").await;
        let asset_id = insert_asset(&fx.db, &fx.library_root, "e.png", b"x", "png").await;
        sqlx::query(
            "INSERT INTO asset_embeddings (asset_id, model_id, dim, embedding, updated_at)
             VALUES (?, 'fake-bge', 2, X'0000000000000040', '2026-01-01T00:00:00Z')",
        )
        .bind(&asset_id)
        .execute(fx.db.pool())
        .await
        .unwrap();
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_EMBED_TEXT, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, _, _) = job_state(&fx.global, &job.id).await;
        assert_eq!(state, "done");
        assert_eq!(attempts, 0);

        let rows: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM asset_embeddings WHERE asset_id = ?")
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
        let asset_id = insert_asset(&fx.db, &fx.library_root, "blue.png", &png, "png").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_COLOR, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, _, _, error) = job_state(&fx.global, &job.id).await;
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
        let asset_id =
            insert_asset(&fx.db, &fx.library_root, "clip.mp4", b"fake-video", "mp4").await;
        let job = insert_job(&fx.global, &fx.library_id, &asset_id, JOB_COLOR, 3).await;

        run_job_once(&fx.worker, job.clone()).await;

        let (state, attempts, _, _) = job_state(&fx.global, &job.id).await;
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
    async fn metadata_backfill_targets_only_av_without_duration() {
        let fx = fixture().await;
        // 视频缺时长 → 要补
        let video = insert_asset(&fx.db, &fx.library_root, "v.mp4", b"x", "mp4").await;
        // 音频缺时长 → 要补
        let audio = insert_asset(&fx.db, &fx.library_root, "a.mp3", b"y", "mp3").await;
        // 图片永远没有 duration，但不需要 ffmpeg 探测 → 不补
        insert_asset(&fx.db, &fx.library_root, "p.png", b"z", "png").await;
        // 视频已有时长 → 不补
        let filled = insert_asset(&fx.db, &fx.library_root, "done.mp4", b"w", "mp4").await;
        sqlx::query("UPDATE assets SET duration_ms = 1000 WHERE id = ?")
            .bind(&filled)
            .execute(fx.db.pool())
            .await
            .unwrap();
        // 已删除的素材 → 不补
        let gone = insert_asset(&fx.db, &fx.library_root, "gone.mp4", b"g", "mp4").await;
        sqlx::query("UPDATE assets SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = ?")
            .bind(&gone)
            .execute(fx.db.pool())
            .await
            .unwrap();

        let count = enqueue_metadata_backfill(&fx.db, &fx.global, &fx.library_id, 200)
            .await
            .unwrap();
        assert_eq!(count, 2);

        let mut queued: Vec<String> = sqlx::query_as::<_, (String,)>(
            "SELECT asset_id FROM analysis_jobs WHERE job_type = ? ORDER BY asset_id",
        )
        .bind(JOB_THUMBNAIL)
        .fetch_all(fx.global.pool())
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
        let running = insert_asset(&fx.db, &fx.library_root, "run.mp4", b"a", "mp4").await;
        let failed = insert_asset(&fx.db, &fx.library_root, "bad.mp4", b"b", "mp4").await;
        let now = now_rfc3339();

        // 已有活跃任务 → 不重复入队
        sqlx::query(
            "INSERT INTO analysis_jobs (id, library_id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES (?, ?, ?, ?, 'running', 0, 0, ?)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&fx.library_id)
        .bind(&running)
        .bind(JOB_THUMBNAIL)
        .bind(&now)
        .execute(fx.global.pool())
        .await
        .unwrap();

        // 历史失败任务 → 允许重试（用户可能是事后才装 ffmpeg）
        sqlx::query(
            "INSERT INTO analysis_jobs (id, library_id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES (?, ?, ?, ?, 'failed', 0, 3, ?)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&fx.library_id)
        .bind(&failed)
        .bind(JOB_THUMBNAIL)
        .bind(&now)
        .execute(fx.global.pool())
        .await
        .unwrap();

        let count = enqueue_metadata_backfill(&fx.db, &fx.global, &fx.library_id, 200)
            .await
            .unwrap();
        assert_eq!(count, 1, "只有 failed 的那条要被重新排队");

        let (asset_id, state): (String, String) = sqlx::query_as(
            "SELECT asset_id, state FROM analysis_jobs
             WHERE asset_id = ? AND state = 'pending'",
        )
        .bind(&failed)
        .fetch_one(fx.global.pool())
        .await
        .unwrap();
        assert_eq!(asset_id, failed);
        assert_eq!(state, "pending");
    }

    #[tokio::test]
    async fn disabled_job_type_is_skipped_and_resumes_when_reenabled() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, &fx.library_root, "x.jpg", b"x", "jpg").await;
        // 缩略图排在前面（priority 更高），哈希排在后面。
        insert_job(&fx.global, &fx.library_id, &asset, JOB_THUMBNAIL, 3).await;
        insert_job(&fx.global, &fx.library_id, &asset, JOB_HASH_FULL, 2).await;

        // 关掉缩略图：应跳过它，取到哈希。
        fx.worker
            .limits
            .apply_setting("analysis.thumbnail_enabled", "false");
        let job = fx
            .worker
            .fetch_next_job()
            .await
            .unwrap()
            .expect("应有哈希任务");
        assert_eq!(job.job_type, JOB_HASH_FULL, "被禁用的缩略图应被跳过");

        // 被跳过的缩略图仍是 pending，没被作废。
        let pending: (String,) =
            sqlx::query_as("SELECT state FROM analysis_jobs WHERE job_type = ? AND asset_id = ?")
                .bind(JOB_THUMBNAIL)
                .bind(&asset)
                .fetch_one(fx.global.pool())
                .await
                .unwrap();
        assert_eq!(pending.0, "pending", "关掉开关的任务应保持待处理");

        // 重新开启后能取回缩略图。
        fx.worker
            .limits
            .apply_setting("analysis.thumbnail_enabled", "true");
        let job = fx
            .worker
            .fetch_next_job()
            .await
            .unwrap()
            .expect("应有缩略图任务");
        assert_eq!(job.job_type, JOB_THUMBNAIL);
    }

    #[tokio::test]
    async fn all_job_types_disabled_returns_no_job() {
        let fx = fixture().await;
        let asset = insert_asset(&fx.db, &fx.library_root, "y.jpg", b"y", "jpg").await;
        insert_job(&fx.global, &fx.library_id, &asset, JOB_THUMBNAIL, 3).await;
        for key in [
            "analysis.thumbnail_enabled",
            "analysis.color_enabled",
            "analysis.embed_enabled",
            "analysis.asr_enabled",
        ] {
            fx.worker.limits.apply_setting(key, "false");
        }
        // hash_full 无开关，但队列里只有 thumbnail，应取不到。
        assert!(fx.worker.fetch_next_job().await.unwrap().is_none());
    }

    #[test]
    fn limits_hot_update_and_clamp() {
        let limits = WorkerLimits::default();
        assert!(limits.job_enabled(JOB_THUMBNAIL));
        // embed 默认 1；调高到 3 再调回，permits 也随之增减。
        assert_eq!(limits.embed.available_permits(), 1);
        limits.apply_setting("analysis.max_embed", "3");
        assert_eq!(limits.embed.available_permits(), 3);
        limits.apply_setting("analysis.max_embed", "8");
        assert_eq!(limits.embed.available_permits(), 8);
        // 超出范围被 clamp 到上限。
        limits.apply_setting("analysis.max_embed", "999");
        assert_eq!(limits.embed.available_permits(), 8);
        // 非法值忽略。
        limits.apply_setting("analysis.max_embed", "abc");
        assert_eq!(limits.embed.available_permits(), 8);
        // 调低只收缩未来许可。
        limits.apply_setting("analysis.max_embed", "2");
        assert_eq!(limits.embed.available_permits(), 2);
    }

    /// 回归：闸门被借满时调低上限。
    ///
    /// 旧实现直接调 `forget_permits`，借出去的许可收不回来，差额被丢掉——
    /// 结果是「界面显示调低了、实际并发没变」，而且调回时 `add_permits` 会凭空翻倍。
    /// 现在差额记账（`debt`），由后续 acquire 逐个作废偿还。
    #[tokio::test]
    async fn lowering_while_saturated_records_debt_and_never_inflates() {
        let limits = WorkerLimits::default();
        // 借满默认的 1 个 embed 许可（真实 worker 也是这样把许可借出去的）。
        let held = limits
            .acquire_gate(Gate::Embed)
            .await
            .expect("embed permit");
        assert_eq!(limits.sem(Gate::Embed).available_permits(), 0);

        // 先调到 3：空闲时补 2 个可用。
        limits.apply_setting("analysis.max_embed", "3");
        assert_eq!(limits.sem(Gate::Embed).available_permits(), 2);
        let held2 = limits.acquire_gate(Gate::Embed).await.expect("permit");
        let held3 = limits.acquire_gate(Gate::Embed).await.expect("permit");
        assert_eq!(limits.sem(Gate::Embed).available_permits(), 0);

        // 借满时调低到 1：收不回借出的 2 个，必须记账而不是丢掉。
        limits.apply_setting("analysis.max_embed", "1");
        assert_eq!(limits.limit_of(Gate::Embed), 1);
        assert_eq!(
            limits.debt_of(Gate::Embed),
            2,
            "借出在外的许可收不回来，应记进 debt"
        );

        // 归还后调回 3：必须先抵扣欠账，不能凭空补许可（旧实现这里会变成 5）。
        drop(held2);
        drop(held3);
        limits.apply_setting("analysis.max_embed", "3");
        assert_eq!(limits.debt_of(Gate::Embed), 0, "调高应先抵扣欠账");
        assert_eq!(
            limits.sem(Gate::Embed).available_permits() + 1, // 仍有 held 借出
            3,
            "总许可（可用 + 借出）必须等于目标值"
        );
        drop(held);
    }

    /// 回归：欠账由 worker 后续「拿到就作废」逐个偿还，最终收敛到新上限。
    #[tokio::test]
    async fn debt_is_repaid_by_subsequent_acquisitions() {
        let limits = WorkerLimits::default();
        // 借满 4 个，再调低到 2：4 个都在外面，debt = 2。
        limits.apply_setting("analysis.max_embed", "4");
        let held: Vec<_> = {
            let mut permits = Vec::new();
            for _ in 0..4 {
                permits.push(limits.acquire_gate(Gate::Embed).await.expect("permit"));
            }
            permits
        };
        assert_eq!(limits.sem(Gate::Embed).available_permits(), 0);
        limits.apply_setting("analysis.max_embed", "2");
        assert_eq!(limits.debt_of(Gate::Embed), 2);

        // 放回 2 个。worker 的下一轮会把这两个作废（等价于这次不放任务进来）。
        let mut held = held;
        drop(held.pop());
        drop(held.pop());
        assert_eq!(limits.sem(Gate::Embed).available_permits(), 2);
        for _ in 0..2 {
            let permit = limits
                .sem(Gate::Embed)
                .clone()
                .try_acquire_owned()
                .expect("应还有可用许可");
            assert!(limits.consume_debt(Gate::Embed), "每拿到一个应偿还一个欠账");
            permit.forget();
        }
        assert_eq!(limits.debt_of(Gate::Embed), 0);
        assert_eq!(
            limits.sem(Gate::Embed).available_permits(),
            0,
            "还清欠账后可用应为 0（2 个仍借出，上限正好 2）"
        );
    }
}
