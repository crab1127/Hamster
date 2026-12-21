//! CLIP embedding 存取与进程内 Top-K（D-057）。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

/// CLIP 会话空闲多久后自动释放（释放约 225 MB 常驻内存）。
pub const CLIP_IDLE_TTL: Duration = Duration::from_secs(120);

use model_runtime::{top_k, ClipEncoder, ModelManager, ModelRole};
use parking_lot::Mutex;

use crate::{db::Db, utils::now_rfc3339};

use super::thumbnail;

pub const JOB_EMBED: &str = "embed";
/// 低于缩略图 / 哈希，高于颜色回填。
pub const EMBED_PRIORITY: i32 = 4;

/// 懒加载的 CLIP 会话；ORT Session 需互斥。
///
/// 只服务「以图搜图 / 图像分析」，文字语义走 `TextEmbedService`。空闲超时后由
/// watchdog 调 [`ClipService::evict_if_idle`] 释放会话，下次用到再懒加载。
pub struct ClipService {
    models: Arc<ModelManager>,
    inner: Mutex<Option<ClipEncoder>>,
    /// 最近一次真正用到编码的时刻；未加载时为 `None`。
    last_used: Mutex<Option<Instant>>,
}

/// 纯判定：会话已加载且距上次使用超过 `ttl` 则回收。
pub(crate) fn should_evict(last_used: Option<Instant>, now: Instant, ttl: Duration) -> bool {
    last_used.is_some_and(|at| now.duration_since(at) >= ttl)
}

impl ClipService {
    pub fn new(models: Arc<ModelManager>) -> Self {
        Self {
            models,
            inner: Mutex::new(None),
            last_used: Mutex::new(None),
        }
    }

    pub fn models(&self) -> &Arc<ModelManager> {
        &self.models
    }

    /// 当前启用的 embedding_clip model_id。
    pub fn enabled_model_id(&self) -> anyhow::Result<Option<String>> {
        let prefs = self.models.preferences()?;
        Ok(prefs
            .enabled
            .get(ModelRole::EmbeddingClip.as_str())
            .cloned())
    }

    pub fn is_clip_enabled(&self) -> bool {
        matches!(self.enabled_model_id(), Ok(Some(_)))
    }

    fn with_encoder<R>(
        &self,
        f: impl FnOnce(&mut ClipEncoder) -> Result<R, model_runtime::ModelError>,
    ) -> Result<R, model_runtime::ModelError> {
        let mut guard = self.inner.lock();
        if guard.is_none() {
            *guard = Some(ClipEncoder::load_enabled(&self.models)?);
        }
        let result = f(guard.as_mut().expect("encoder just loaded"));
        // 任何一次真实使用都续期；加载失败（guard 仍 None）不记时间。
        if guard.is_some() {
            *self.last_used.lock() = Some(Instant::now());
        }
        result
    }

    /// 模型切换后丢掉旧会话。
    pub fn invalidate(&self) {
        *self.inner.lock() = None;
        *self.last_used.lock() = None;
    }

    /// 空闲超过 `ttl` 则释放会话并清零计时；返回是否真的释放了。
    /// watchdog 每 30s 调一次，未加载时是 no-op。
    pub fn evict_if_idle(&self, ttl: Duration) -> bool {
        // watchdog 在 tokio 任务里跑，编码期间 inner 会被 spawn_blocking 持有；
        // 用 try_lock 避免阻塞 worker 线程——这一 tick 跳过，30s 后再看。
        let mut guard = match self.inner.try_lock() {
            Some(guard) => guard,
            None => return false,
        };
        if guard.is_none() {
            return false;
        }
        if should_evict(*self.last_used.lock(), Instant::now(), ttl) {
            *guard = None;
            *self.last_used.lock() = None;
            true
        } else {
            false
        }
    }

    pub fn encode_image_path(&self, path: &Path) -> Result<Vec<f32>, model_runtime::ModelError> {
        self.with_encoder(|enc| enc.encode_image_path(path))
    }

    pub fn model_id_loaded(&self) -> Result<String, model_runtime::ModelError> {
        self.with_encoder(|enc| Ok(enc.model_id().to_string()))
    }
}

pub fn packing_f32_le(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub fn unpacking_f32_le(bytes: &[u8]) -> Option<Vec<f32>> {
    if !bytes.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Some(out)
}

pub async fn upsert_embedding(
    db: &Db,
    asset_id: &str,
    model_id: &str,
    dim: i64,
    embedding: &[f32],
) -> anyhow::Result<()> {
    let blob = packing_f32_le(embedding);
    let now = now_rfc3339();
    let asset_id = asset_id.to_string();
    let model_id = model_id.to_string();
    db.write(move |pool| async move {
        sqlx::query(
            "INSERT INTO asset_embeddings (asset_id, model_id, dim, embedding, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(asset_id, model_id) DO UPDATE SET
                 dim = excluded.dim,
                 embedding = excluded.embedding,
                 updated_at = excluded.updated_at",
        )
        .bind(&asset_id)
        .bind(&model_id)
        .bind(dim)
        .bind(&blob)
        .bind(&now)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 删掉某素材在指定模型下的向量（描述被清空、或编码期间描述又变了时用）。
pub async fn delete_embedding(db: &Db, asset_id: &str, model_id: &str) -> anyhow::Result<()> {
    let asset_id = asset_id.to_string();
    let model_id = model_id.to_string();
    db.write(move |pool| async move {
        sqlx::query("DELETE FROM asset_embeddings WHERE asset_id = ? AND model_id = ?")
            .bind(&asset_id)
            .bind(&model_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

pub async fn load_embeddings_for_model(
    db: &Db,
    model_id: &str,
) -> anyhow::Result<Vec<(String, Vec<f32>)>> {
    let rows: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT asset_id, embedding FROM asset_embeddings WHERE model_id = ?")
            .bind(model_id)
            .fetch_all(db.pool())
            .await?;

    let mut out = Vec::with_capacity(rows.len());
    for (id, blob) in rows {
        if let Some(vec) = unpacking_f32_le(&blob) {
            out.push((id, vec));
        }
    }
    Ok(out)
}

pub async fn load_embedding(
    db: &Db,
    asset_id: &str,
    model_id: &str,
) -> anyhow::Result<Option<Vec<f32>>> {
    let blob: Option<Vec<u8>> = sqlx::query_scalar(
        "SELECT embedding FROM asset_embeddings WHERE asset_id = ? AND model_id = ?",
    )
    .bind(asset_id)
    .bind(model_id)
    .fetch_optional(db.pool())
    .await?;
    Ok(blob.and_then(|b| unpacking_f32_le(&b)))
}

/// 是否值得给该扩展名算 embedding（图 / 视频）。
pub fn is_embeddable_extension(extension: Option<&str>) -> bool {
    matches!(
        thumbnail::media_kind(extension),
        thumbnail::MediaKind::Image | thumbnail::MediaKind::Video
    )
}

pub fn embed_extension_sql_list() -> String {
    // 图片 + 常见视频，与 thumbnail::media_kind 对齐。
    let mut exts: Vec<&str> = thumbnail::IMAGE_EXTENSIONS.to_vec();
    exts.extend(thumbnail::VIDEO_EXTENSIONS.iter().copied());
    exts.into_iter()
        .map(|e| format!("'{e}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// 解析编码用的图片路径：静图用源文件；视频用 medium 缩略图。
pub async fn resolve_encode_path(
    db: &Db,
    asset_id: &str,
    file_path: &str,
    extension: Option<&str>,
) -> anyhow::Result<Result<PathBuf, EncodePathPending>> {
    match thumbnail::media_kind(extension) {
        thumbnail::MediaKind::Image => {
            let path = PathBuf::from(file_path);
            if !path.is_file() {
                return Ok(Err(EncodePathPending::MissingSource(file_path.to_string())));
            }
            Ok(Ok(path))
        }
        thumbnail::MediaKind::Video => {
            let row = super::db::thumbnail_row(db, asset_id, "medium").await?;
            match row {
                Some(thumb) if Path::new(&thumb.file_path).is_file() => {
                    Ok(Ok(PathBuf::from(thumb.file_path)))
                }
                _ => Ok(Err(EncodePathPending::WaitingThumbnail)),
            }
        }
        _ => Ok(Err(EncodePathPending::Unsupported)),
    }
}

#[derive(Debug)]
pub enum EncodePathPending {
    WaitingThumbnail,
    MissingSource(String),
    Unsupported,
}

/// 存量回填：有图/视频、尚无当前模型 embedding、且未有活跃/历史 embed 任务时入队。
pub async fn enqueue_embed_backfill(
    library: &Db,
    global: &Db,
    library_id: &str,
    model_id: &str,
    limit: i64,
) -> anyhow::Result<u64> {
    if limit <= 0 || model_id.is_empty() {
        return Ok(0);
    }

    let sql = format!(
        "SELECT a.id FROM assets a
         WHERE a.deleted_at IS NULL
           AND a.extension IN ({})
           AND NOT EXISTS (
               SELECT 1 FROM asset_embeddings e
               WHERE e.asset_id = a.id AND e.model_id = ?
           )
         ORDER BY a.created_at ASC
         LIMIT ?",
        embed_extension_sql_list()
    );

    let candidates: Vec<(String,)> = sqlx::query_as(&sql)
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
        .bind(JOB_EMBED)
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
                .bind(JOB_EMBED)
                .bind(EMBED_PRIORITY)
                .bind(&now)
                .execute(&pool)
                .await?;
            }
            Ok(())
        })
        .await?;

    tracing::info!(count, model_id, "存量素材已补入 embed 任务");
    Ok(count)
}

/// Top-K 检索，返回按相似度降序的 (asset_id, score)。
pub fn rank_by_query(
    query: &[f32],
    items: &[(String, Vec<f32>)],
    k: usize,
    exclude: Option<&str>,
) -> Vec<(String, f32)> {
    let filtered: Vec<(String, Vec<f32>)> = match exclude {
        Some(id) => items.iter().filter(|(aid, _)| aid != id).cloned().collect(),
        None => items.to_vec(),
    };
    top_k(query, &filtered, k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_idle_eviction_boundaries() {
        let now = Instant::now();
        let ttl = Duration::from_secs(120);
        // 未加载：永不回收。
        assert!(!should_evict(None, now, ttl));
        // 刚用过：不回收。
        assert!(!should_evict(Some(now), now, ttl));
        // 还差 1ms：不回收。
        assert!(!should_evict(
            Some(now - ttl + Duration::from_millis(1)),
            now,
            ttl
        ));
        // 刚好到阈值：回收。
        assert!(should_evict(Some(now - ttl), now, ttl));
        // 超时更久：回收。
        assert!(should_evict(Some(now - ttl * 2), now, ttl));
    }

    struct Fixture {
        library: Db,
        global: Db,
        library_id: String,
    }

    async fn fixture() -> Fixture {
        let fx = crate::test_support::dual_db().await;
        std::mem::forget(fx.dir);
        Fixture {
            library: fx.library,
            global: fx.global,
            library_id: fx.library_id,
        }
    }

    async fn insert_image(db: &Db, id: &str) {
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'png', 0, ?, ?)",
        )
        .bind(id)
        .bind(format!("C:/lib/{id}.png"))
        .bind(format!("{id}.png"))
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
    }

    async fn insert_job(global: &Db, library_id: &str, asset_id: &str, state: &str, result: &str) {
        sqlx::query(
            "INSERT INTO analysis_jobs (id, library_id, asset_id, job_type, state, priority, attempts, result_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(library_id)
        .bind(asset_id)
        .bind(JOB_EMBED)
        .bind(state)
        .bind(EMBED_PRIORITY)
        .bind(result)
        .bind(now_rfc3339())
        .execute(global.pool())
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn backfill_ignores_finished_skipped_job() {
        let fx = fixture().await;
        insert_image(&fx.library, "a").await;
        // CLIP 未装时的历史任务：done + skipped，不该把素材永久钉死在“已处理”。
        insert_job(
            &fx.global,
            &fx.library_id,
            "a",
            "done",
            "{\"skipped\":\"clip_disabled\"}",
        )
        .await;

        assert_eq!(
            enqueue_embed_backfill(&fx.library, &fx.global, &fx.library_id, "clip", 100)
                .await
                .unwrap(),
            1
        );

        // 已补向量后不再重复入队。
        sqlx::query(
            "INSERT INTO asset_embeddings (asset_id, model_id, dim, embedding, updated_at)
             VALUES ('a', 'clip', 2, X'0000000000000040', '2026-01-01T00:00:00Z')",
        )
        .execute(fx.library.pool())
        .await
        .unwrap();
        sqlx::query("UPDATE analysis_jobs SET state = 'done' WHERE asset_id = 'a'")
            .execute(fx.global.pool())
            .await
            .unwrap();
        assert_eq!(
            enqueue_embed_backfill(&fx.library, &fx.global, &fx.library_id, "clip", 100)
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn backfill_still_respects_active_job() {
        let fx = fixture().await;
        insert_image(&fx.library, "a").await;
        insert_job(&fx.global, &fx.library_id, "a", "pending", "null").await;
        assert_eq!(
            enqueue_embed_backfill(&fx.library, &fx.global, &fx.library_id, "clip", 100)
                .await
                .unwrap(),
            0
        );
    }
}
