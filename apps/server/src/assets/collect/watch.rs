//! 订阅数据层（Step 4）：监听目标 + 已发现条目。
//!
//! 只管表怎么读写。调度判断（是否到期、退避多久）在 `scheduler.rs`，
//! 但与数据库交互的原子操作（插入/认领条目）在这里。

use crate::{db::Db, utils::now_rfc3339};

pub const KIND_PLAYLIST: &str = "playlist";
pub const KIND_LIVE: &str = "live";

pub const ENTRY_DISCOVERED: &str = "discovered";
pub const ENTRY_QUEUED: &str = "queued";
pub const ENTRY_COMPLETED: &str = "completed";
pub const ENTRY_FAILED: &str = "failed";

/// 优先级取值范围（数值越大越优先领取队列并发空位；0 = 普通）。
pub const PRIORITY_MIN: i64 = -100;
pub const PRIORITY_MAX: i64 = 100;

/// 一条监听目标。
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WatchTargetRow {
    pub id: String,
    pub kind: String,
    pub resolver_id: String,
    pub source_url: String,
    pub url_key: String,
    pub canonical_id: String,
    pub title: Option<String>,
    pub library_id: String,
    pub quality_id: Option<String>,
    pub format_id: Option<String>,
    pub headers_json: Option<String>,
    pub enabled: i64,
    pub interval_seconds: i64,
    /// 任务领取优先级：越大越优先拿到并发空位（默认 0）。
    pub priority: i64,
    pub last_checked_at: Option<String>,
    pub last_error: Option<String>,
    pub consecutive_failures: i64,
    /// 最近一次直播检查结果：`live` / `not_live` / `upcoming` / `ended` / `unknown`。
    pub last_live_status: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 建订阅所需的输入；id / 时间由本层生成。
#[derive(Debug, Clone)]
pub struct NewWatchTarget {
    pub kind: String,
    pub resolver_id: String,
    pub source_url: String,
    pub url_key: String,
    pub canonical_id: String,
    pub title: Option<String>,
    pub library_id: String,
    pub quality_id: Option<String>,
    pub format_id: Option<String>,
    pub headers_json: Option<String>,
    pub interval_seconds: i64,
    /// 任务领取优先级：越大越优先拿到并发空位（默认 0）。
    pub priority: i64,
}

pub async fn insert_target(db: &Db, input: NewWatchTarget) -> anyhow::Result<WatchTargetRow> {
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query(
            "INSERT INTO watch_targets
                 (id, kind, resolver_id, source_url, url_key, canonical_id, title, library_id,
                  quality_id, format_id, headers_json, enabled, interval_seconds, priority,
                  consecutive_failures, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?)",
        )
        .bind(&id)
        .bind(&input.kind)
        .bind(&input.resolver_id)
        .bind(&input.source_url)
        .bind(&input.url_key)
        .bind(&input.canonical_id)
        .bind(&input.title)
        .bind(&input.library_id)
        .bind(&input.quality_id)
        .bind(&input.format_id)
        .bind(&input.headers_json)
        .bind(input.interval_seconds)
        .bind(input.priority)
        .bind(&now)
        .bind(&now)
        .execute(&pool)
        .await?;

        Ok(
            sqlx::query_as::<_, WatchTargetRow>("SELECT * FROM watch_targets WHERE id = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await?,
        )
    })
    .await
}

pub async fn list_targets(db: &Db, kind: Option<&str>) -> anyhow::Result<Vec<WatchTargetRow>> {
    let kind = kind.map(str::to_string);
    db.write(move |pool| async move {
        let rows = match kind {
            Some(kind) => {
                sqlx::query_as::<_, WatchTargetRow>(
                    "SELECT * FROM watch_targets WHERE kind = ? ORDER BY created_at DESC",
                )
                .bind(kind)
                .fetch_all(&pool)
                .await?
            }
            None => {
                sqlx::query_as::<_, WatchTargetRow>(
                    "SELECT * FROM watch_targets ORDER BY created_at DESC",
                )
                .fetch_all(&pool)
                .await?
            }
        };
        Ok(rows)
    })
    .await
}

pub async fn find_target_by_key(
    db: &Db,
    kind: &str,
    url_key: &str,
) -> anyhow::Result<Option<WatchTargetRow>> {
    let (kind, url_key) = (kind.to_string(), url_key.to_string());
    db.write(move |pool| async move {
        Ok(sqlx::query_as::<_, WatchTargetRow>(
            "SELECT * FROM watch_targets WHERE kind = ? AND url_key = ?",
        )
        .bind(kind)
        .bind(url_key)
        .fetch_optional(&pool)
        .await?)
    })
    .await
}

pub async fn get_target(db: &Db, id: &str) -> anyhow::Result<Option<WatchTargetRow>> {
    let id = id.to_string();
    db.write(move |pool| async move {
        Ok(
            sqlx::query_as::<_, WatchTargetRow>("SELECT * FROM watch_targets WHERE id = ?")
                .bind(id)
                .fetch_optional(&pool)
                .await?,
        )
    })
    .await
}

pub async fn delete_target(db: &Db, id: &str) -> anyhow::Result<()> {
    let id = id.to_string();
    db.write(move |pool| async move {
        let mut tx = pool.begin().await?;
        // 任务与订阅解绑但不删任务：已排队/进行中的任务照常跑，只是不再继承该订阅的优先级。
        sqlx::query("UPDATE download_tasks SET watch_target_id = NULL WHERE watch_target_id = ?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM watch_entries WHERE watch_target_id = ?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM watch_targets WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    })
    .await
}

pub async fn set_enabled(db: &Db, id: &str, enabled: bool) -> anyhow::Result<()> {
    let (id, now) = (id.to_string(), now_rfc3339());
    db.write(move |pool| async move {
        sqlx::query("UPDATE watch_targets SET enabled = ?, updated_at = ? WHERE id = ?")
            .bind(if enabled { 1 } else { 0 })
            .bind(now)
            .bind(id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

/// 修改目标的领取优先级（越大越优先）；调用方负责范围校验。
pub async fn set_priority(db: &Db, id: &str, priority: i64) -> anyhow::Result<()> {
    let (id, now) = (id.to_string(), now_rfc3339());
    db.write(move |pool| async move {
        sqlx::query("UPDATE watch_targets SET priority = ?, updated_at = ? WHERE id = ?")
            .bind(priority)
            .bind(now)
            .bind(id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

/// 写入最近一次直播检查结果。播放列表订阅不使用这一列。
pub async fn set_last_live_status(db: &Db, id: &str, status: &str) -> anyhow::Result<()> {
    let (id, status, now) = (id.to_string(), status.to_string(), now_rfc3339());
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE watch_targets
                SET last_live_status = ?, updated_at = ?
              WHERE id = ?",
        )
        .bind(status)
        .bind(now)
        .bind(id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 一次检查结束：成功清空失败计数，失败 +1；两者都刷新 last_checked_at。
pub async fn finish_check(
    db: &Db,
    id: &str,
    error: Option<&str>,
) -> anyhow::Result<Option<WatchTargetRow>> {
    let (id, error, now) = (id.to_string(), error.map(str::to_string), now_rfc3339());
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE watch_targets
                SET last_checked_at = ?, last_error = ?,
                    consecutive_failures = CASE WHEN ? IS NULL THEN 0 ELSE consecutive_failures + 1 END,
                    updated_at = ?
              WHERE id = ?",
        )
        .bind(&now)
        .bind(&error)
        .bind(&error)
        .bind(&now)
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(sqlx::query_as::<_, WatchTargetRow>("SELECT * FROM watch_targets WHERE id = ?")
            .bind(id)
            .fetch_optional(&pool)
            .await?)
    })
    .await
}

/// 已发现条目。
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WatchEntryRow {
    pub id: String,
    pub watch_target_id: String,
    pub entry_key: String,
    pub entry_url: String,
    pub title: Option<String>,
    pub task_id: Option<String>,
    pub state: String,
    pub first_seen_at: String,
    pub updated_at: String,
}

/// 原子地记录一批新条目；`INSERT OR IGNORE` + UNIQUE 保证重复检查不会重复入队。
/// 返回真正新插入的条目（调用方据此决定是否创建下载任务）。
pub async fn track_entries(
    db: &Db,
    target_id: &str,
    entries: &[hdm_resolver::PlaylistEntry],
) -> anyhow::Result<Vec<WatchEntryRow>> {
    let target_id = target_id.to_string();
    let now = now_rfc3339();
    let values: Vec<(String, String, String)> = entries
        .iter()
        .map(|entry| (entry.id.clone(), entry.url.clone(), entry.title.clone()))
        .collect();

    db.write(move |pool| async move {
        let mut inserted = Vec::new();
        let mut tx = pool.begin().await?;
        for (key, url, title) in values {
            let entry_id = uuid::Uuid::now_v7().to_string();
            let result = sqlx::query(
                "INSERT OR IGNORE INTO watch_entries
                    (id, watch_target_id, entry_key, entry_url, title, state, first_seen_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, 'discovered', ?, ?)",
            )
            .bind(&entry_id)
            .bind(&target_id)
            .bind(&key)
            .bind(&url)
            .bind(&title)
            .bind(&now)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() > 0 {
                inserted.push(WatchEntryRow {
                    id: entry_id,
                    watch_target_id: target_id.clone(),
                    entry_key: key,
                    entry_url: url,
                    title: Some(title),
                    task_id: None,
                    state: ENTRY_DISCOVERED.to_string(),
                    first_seen_at: now.clone(),
                    updated_at: now.clone(),
                });
            }
        }
        tx.commit().await?;
        Ok(inserted)
    })
    .await
}

/// 更新一条已发现条目的状态。入队时 task_id 存任务 id，失败时存错误摘要。
pub async fn mark_entry(
    db: &Db,
    entry_id: &str,
    state: &str,
    task_id: Option<&str>,
) -> anyhow::Result<()> {
    let (entry_id, state, task_id, now) = (
        entry_id.to_string(),
        state.to_string(),
        task_id.map(str::to_string),
        now_rfc3339(),
    );
    db.write(move |pool| async move {
        sqlx::query("UPDATE watch_entries SET state = ?, task_id = ?, updated_at = ? WHERE id = ?")
            .bind(state)
            .bind(task_id)
            .bind(now)
            .bind(entry_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

pub async fn list_entries(db: &Db, target_id: &str) -> anyhow::Result<Vec<WatchEntryRow>> {
    let target_id = target_id.to_string();
    db.write(move |pool| async move {
        Ok(sqlx::query_as::<_, WatchEntryRow>(
            "SELECT * FROM watch_entries WHERE watch_target_id = ? ORDER BY first_seen_at DESC",
        )
        .bind(target_id)
        .fetch_all(&pool)
        .await?)
    })
    .await
}

/// 统计每种状态的条目数，供列表页展示「已发现 / 已入队」。
pub async fn count_entries(db: &Db, target_id: &str) -> anyhow::Result<(i64, i64, i64)> {
    let target_id = target_id.to_string();
    db.write(move |pool| async move {
        let row: (i64, i64, i64) = sqlx::query_as(
            "SELECT
                COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN state IN ('queued', 'completed') THEN 1 ELSE 0 END), 0) AS queued,
                COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed
             FROM watch_entries WHERE watch_target_id = ?",
        )
        .bind(target_id)
        .fetch_one(&pool)
        .await?;
        Ok(row)
    })
    .await
}

// ============ 直播间场次（Step 5） ============

pub const SESSION_RECORDING: &str = "recording";
pub const SESSION_ENDED: &str = "ended";

/// 一场直播的录制记录。
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LiveSessionRow {
    pub id: String,
    pub watch_target_id: String,
    pub session_key: String,
    pub status: String,
    pub task_id: Option<String>,
    pub title: Option<String>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub last_seen_live_at: Option<String>,
    /// 用户对本场主动停止或取消。同一场仍开播时不再自动续录。
    pub user_stopped: i64,
}

/// 当前活跃（正在录制）的场次。部分唯一索引保证每个目标最多一条。
pub async fn get_active_session(
    db: &Db,
    target_id: &str,
) -> anyhow::Result<Option<LiveSessionRow>> {
    let target_id = target_id.to_string();
    db.write(move |pool| async move {
        Ok(sqlx::query_as::<_, LiveSessionRow>(
            "SELECT * FROM live_sessions
              WHERE watch_target_id = ? AND status = 'recording'
              LIMIT 1",
        )
        .bind(target_id)
        .fetch_optional(&pool)
        .await?)
    })
    .await
}

/// 原子地确保目标存在一个活跃场次。
///
/// 返回 `(场次, 是否本次新建)`：同一场直播重复检测时 `INSERT OR IGNORE` 被
/// 部分唯一索引拦下，返回已有场次且 `inserted = false`，调用方据此避免重复建任务。
pub async fn start_live_session(
    db: &Db,
    target_id: &str,
    title: Option<&str>,
) -> anyhow::Result<(LiveSessionRow, bool)> {
    let target_id = target_id.to_string();
    let title = title.map(str::to_string);
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let id = uuid::Uuid::now_v7().to_string();
        let session_key = format!("{target_id}:{now}");
        let result = sqlx::query(
            "INSERT OR IGNORE INTO live_sessions
                (id, watch_target_id, session_key, status, title, started_at, last_seen_live_at)
             VALUES (?, ?, ?, 'recording', ?, ?, ?)",
        )
        .bind(&id)
        .bind(&target_id)
        .bind(&session_key)
        .bind(&title)
        .bind(&now)
        .bind(&now)
        .execute(&pool)
        .await?;
        let inserted = result.rows_affected() > 0;
        let row = sqlx::query_as::<_, LiveSessionRow>(
            "SELECT * FROM live_sessions
              WHERE watch_target_id = ? AND status = 'recording'
              LIMIT 1",
        )
        .bind(&target_id)
        .fetch_one(&pool)
        .await?;
        Ok((row, inserted))
    })
    .await
}

/// 绑定录制任务 id；同时刷新最近一次看到开播的时间，并清掉用户停录标记。
pub async fn attach_session_task(db: &Db, session_id: &str, task_id: &str) -> anyhow::Result<()> {
    let (session_id, task_id, now) = (session_id.to_string(), task_id.to_string(), now_rfc3339());
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE live_sessions
                SET task_id = ?, last_seen_live_at = ?, user_stopped = 0
              WHERE id = ?",
        )
        .bind(task_id)
        .bind(now)
        .bind(session_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 按任务找到仍活跃的场次。任务停止或取消时用来记下用户停录。
pub async fn get_active_session_by_task(
    db: &Db,
    task_id: &str,
) -> anyhow::Result<Option<LiveSessionRow>> {
    let task_id = task_id.to_string();
    db.write(move |pool| async move {
        Ok(sqlx::query_as::<_, LiveSessionRow>(
            "SELECT * FROM live_sessions
              WHERE task_id = ? AND status = 'recording'
              LIMIT 1",
        )
        .bind(task_id)
        .fetch_optional(&pool)
        .await?)
    })
    .await
}

/// 标记或清除当前活跃场次的用户停录。没有活跃场次时是空操作。
pub async fn set_session_user_stopped(
    db: &Db,
    target_id: &str,
    stopped: bool,
) -> anyhow::Result<()> {
    let (target_id, stopped) = (target_id.to_string(), if stopped { 1 } else { 0 });
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE live_sessions
                SET user_stopped = ?
              WHERE watch_target_id = ? AND status = 'recording'",
        )
        .bind(stopped)
        .bind(target_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 任务仍在占用本场录制：排队、准备、录制中。
/// 暂停不算占用：直播拉流地址会过期，暂停后要重新解析再开一段。
pub fn live_task_is_open(state: &str) -> bool {
    matches!(
        state,
        super::task::STATE_QUEUED | super::task::STATE_PREPARING | super::task::STATE_DOWNLOADING
    )
}

/// 界面上的「录制中」：任务已经在排队或正在跑。暂停不算正在录。
pub fn live_task_is_recording(state: &str) -> bool {
    matches!(
        state,
        super::task::STATE_QUEUED | super::task::STATE_PREPARING | super::task::STATE_DOWNLOADING
    )
}

/// 本场还要不要新建录制任务。
///
/// 用户停录后同一场不再自动续录。任务缺失、已结束，或重启后停在暂停时，
/// 仍开播就可以再建一条。
pub fn live_session_needs_task(
    user_stopped: bool,
    task_id: Option<&str>,
    task_state: Option<&str>,
) -> bool {
    if user_stopped {
        return false;
    }
    match (task_id, task_state) {
        (None, _) => true,
        (Some(_), None) => true,
        (Some(_), Some(state)) => !live_task_is_open(state),
    }
}

/// 删除当前绑定任务后，把活跃场次恢复成可再次开录。
pub async fn detach_session_task(db: &Db, task_id: &str) -> anyhow::Result<()> {
    let task_id = task_id.to_string();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE live_sessions
                SET task_id = NULL, user_stopped = 0
              WHERE task_id = ? AND status = 'recording'",
        )
        .bind(task_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 刷新「最近一次确认仍在直播」的时间，用于展示与判断陈旧场次。
pub async fn touch_session(db: &Db, session_id: &str) -> anyhow::Result<()> {
    let (session_id, now) = (session_id.to_string(), now_rfc3339());
    db.write(move |pool| async move {
        sqlx::query("UPDATE live_sessions SET last_seen_live_at = ? WHERE id = ?")
            .bind(now)
            .bind(session_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

/// 结束目标当前的活跃场次（检测到不在播 / 已结束）。返回是否确实结束了一条。
pub async fn end_active_session(db: &Db, target_id: &str) -> anyhow::Result<bool> {
    let (target_id, now) = (target_id.to_string(), now_rfc3339());
    db.write(move |pool| async move {
        let result = sqlx::query(
            "UPDATE live_sessions
                SET status = 'ended', ended_at = ?
              WHERE watch_target_id = ? AND status = 'recording'",
        )
        .bind(now)
        .bind(target_id)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected() > 0)
    })
    .await
}

pub async fn list_sessions(db: &Db, target_id: &str) -> anyhow::Result<Vec<LiveSessionRow>> {
    let target_id = target_id.to_string();
    db.write(move |pool| async move {
        Ok(sqlx::query_as::<_, LiveSessionRow>(
            "SELECT * FROM live_sessions
              WHERE watch_target_id = ?
              ORDER BY started_at DESC",
        )
        .bind(target_id)
        .fetch_all(&pool)
        .await?)
    })
    .await
}

pub async fn count_sessions(db: &Db, target_id: &str) -> anyhow::Result<i64> {
    let target_id = target_id.to_string();
    db.write(move |pool| async move {
        let (count,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM live_sessions WHERE watch_target_id = ?")
                .bind(target_id)
                .fetch_one(&pool)
                .await?;
        Ok(count)
    })
    .await
}

/// 把任务与监听目标关联起来（0005 预留的两列），便于按订阅查看任务与幂等排查。
pub async fn link_task(
    db: &Db,
    task_id: &str,
    target_id: &str,
    dedupe_key: &str,
) -> anyhow::Result<()> {
    let (task_id, target_id, dedupe_key) = (
        task_id.to_string(),
        target_id.to_string(),
        dedupe_key.to_string(),
    );
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE download_tasks
                SET watch_target_id = ?, dedupe_key = ?
              WHERE id = ?",
        )
        .bind(target_id)
        .bind(dedupe_key)
        .bind(task_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_db() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect_global(&dir.path().join("test.db"))
            .await
            .unwrap();
        (dir, db)
    }

    fn new_target(url: &str) -> NewWatchTarget {
        NewWatchTarget {
            kind: KIND_PLAYLIST.to_string(),
            resolver_id: RESOLVER_TEST.to_string(),
            source_url: url.to_string(),
            url_key: download::stable_url_key(url),
            canonical_id: String::new(),
            title: Some("测试合集".to_string()),
            library_id: "lib1".to_string(),
            quality_id: Some("best".to_string()),
            format_id: None,
            headers_json: None,
            interval_seconds: 1800,
            priority: 0,
        }
    }

    const RESOLVER_TEST: &str = "ytdlp";

    fn entry(id: &str) -> hdm_resolver::PlaylistEntry {
        hdm_resolver::PlaylistEntry {
            id: id.to_string(),
            url: format!("https://www.bilibili.com/video/{id}"),
            title: format!("条目 {id}"),
            duration_ms: Some(60_000),
        }
    }

    #[tokio::test]
    async fn insert_and_dedupe_by_url_key() {
        let (_dir, db) = test_db().await;
        let url = "https://space.bilibili.com/123/channel/seriesdetail?sid=1";
        let first = insert_target(&db, new_target(url)).await.unwrap();
        assert_eq!(first.enabled, 1);
        assert_eq!(first.interval_seconds, 1800);

        // 同一 url_key 的重复插入违反 UNIQUE，但 find_target_by_key 能查到原记录。
        let found = find_target_by_key(&db, KIND_PLAYLIST, &first.url_key)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(found.id, first.id);

        let second = insert_target(&db, new_target("https://space.bilibili.com/999/channel/x"))
            .await
            .unwrap();
        assert_ne!(second.id, first.id);
        assert_eq!(
            list_targets(&db, Some(KIND_PLAYLIST)).await.unwrap().len(),
            2
        );
    }

    #[tokio::test]
    async fn track_entries_is_idempotent() {
        let (_dir, db) = test_db().await;
        let target = insert_target(&db, new_target("https://space.bilibili.com/123/channel/x"))
            .await
            .unwrap();
        let entries = vec![entry("BV1"), entry("BV2"), entry("BV1")];

        let first = track_entries(&db, &target.id, &entries).await.unwrap();
        assert_eq!(first.len(), 2, "同批次重复 id 只记一次");
        let second = track_entries(&db, &target.id, &entries).await.unwrap();
        assert!(second.is_empty(), "再次检查不应产生新条目");

        let all = list_entries(&db, &target.id).await.unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().all(|e| e.state == ENTRY_DISCOVERED));

        mark_entry(&db, &first[0].id, ENTRY_QUEUED, Some("task-1"))
            .await
            .unwrap();
        let (total, queued, failed) = count_entries(&db, &target.id).await.unwrap();
        assert_eq!(total, 2);
        assert_eq!(queued, 1);
        assert_eq!(failed, 0);
    }

    #[tokio::test]
    async fn enable_delete_and_check_result() {
        let (_dir, db) = test_db().await;
        let target = insert_target(&db, new_target("https://space.bilibili.com/123/channel/x"))
            .await
            .unwrap();

        set_enabled(&db, &target.id, false).await.unwrap();
        assert_eq!(
            get_target(&db, &target.id).await.unwrap().unwrap().enabled,
            0
        );

        set_priority(&db, &target.id, 10).await.unwrap();
        assert_eq!(
            get_target(&db, &target.id).await.unwrap().unwrap().priority,
            10
        );
        set_priority(&db, &target.id, -5).await.unwrap();
        assert_eq!(
            get_target(&db, &target.id).await.unwrap().unwrap().priority,
            -5
        );

        let row = finish_check(&db, &target.id, Some("上游 403"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.consecutive_failures, 1);
        assert_eq!(row.last_error.as_deref(), Some("上游 403"));
        assert!(row.last_checked_at.is_some());

        let row = finish_check(&db, &target.id, None).await.unwrap().unwrap();
        assert_eq!(row.consecutive_failures, 0, "成功后清零失败计数");
        assert_eq!(row.last_error, None);

        delete_target(&db, &target.id).await.unwrap();
        assert!(get_target(&db, &target.id).await.unwrap().is_none());
        assert!(
            list_entries(&db, &target.id).await.unwrap().is_empty(),
            "删除订阅级联清条目"
        );
    }

    fn new_live_target(url: &str) -> NewWatchTarget {
        NewWatchTarget {
            kind: KIND_LIVE.to_string(),
            interval_seconds: 300,
            ..new_target(url)
        }
    }

    #[tokio::test]
    async fn live_session_is_single_active_per_target() {
        let (_dir, db) = test_db().await;
        let target = insert_target(&db, new_live_target("https://live.bilibili.com/123"))
            .await
            .unwrap();

        let (first, inserted) = start_live_session(&db, &target.id, Some("主播A"))
            .await
            .unwrap();
        assert!(inserted);
        assert_eq!(first.status, SESSION_RECORDING);
        assert!(first.task_id.is_none());

        // 重复检测到开播：复用同一场，不会生成第二条活跃场次。
        let (second, inserted_again) = start_live_session(&db, &target.id, Some("主播A"))
            .await
            .unwrap();
        assert!(!inserted_again);
        assert_eq!(second.id, first.id);
        assert_eq!(count_sessions(&db, &target.id).await.unwrap(), 1);

        attach_session_task(&db, &first.id, "task-1").await.unwrap();
        touch_session(&db, &first.id).await.unwrap();
        let active = get_active_session(&db, &target.id).await.unwrap().unwrap();
        assert_eq!(active.task_id.as_deref(), Some("task-1"));
        assert!(active.last_seen_live_at.is_some());

        // 直播结束：关闭场次；下一场开播创建新场次。
        assert!(end_active_session(&db, &target.id).await.unwrap());
        assert!(
            !end_active_session(&db, &target.id).await.unwrap(),
            "重复结束不应再命中"
        );
        assert!(get_active_session(&db, &target.id).await.unwrap().is_none());

        let (third, inserted_new) = start_live_session(&db, &target.id, None).await.unwrap();
        assert!(inserted_new, "结束后的下一场应允许新场次");
        assert_ne!(third.id, first.id);
        assert_eq!(count_sessions(&db, &target.id).await.unwrap(), 2);

        let sessions = list_sessions(&db, &target.id).await.unwrap();
        assert_eq!(sessions.len(), 2);
        assert!(sessions
            .iter()
            .any(|s| s.status == SESSION_ENDED && s.ended_at.is_some()));
        assert!(sessions
            .iter()
            .any(|s| s.status == SESSION_RECORDING && s.id == third.id));
    }

    #[tokio::test]
    async fn live_sessions_are_scoped_per_target() {
        let (_dir, db) = test_db().await;
        let a = insert_target(&db, new_live_target("https://live.bilibili.com/1"))
            .await
            .unwrap();
        let b = insert_target(&db, new_live_target("https://live.bilibili.com/2"))
            .await
            .unwrap();

        let (sa, inserted_a) = start_live_session(&db, &a.id, Some("A")).await.unwrap();
        let (sb, inserted_b) = start_live_session(&db, &b.id, Some("B")).await.unwrap();
        assert!(inserted_a && inserted_b);
        assert_ne!(sa.id, sb.id, "不同直播间各开各的场次");

        assert!(end_active_session(&db, &a.id).await.unwrap());
        assert!(get_active_session(&db, &a.id).await.unwrap().is_none());
        assert!(
            get_active_session(&db, &b.id).await.unwrap().is_some(),
            "结束 A 不影响 B"
        );
    }

    #[test]
    fn live_session_needs_task_follows_bound_task_state() {
        assert!(live_session_needs_task(false, None, None));
        assert!(live_session_needs_task(false, Some("gone"), None));
        assert!(live_session_needs_task(
            false,
            Some("t1"),
            Some(super::super::task::STATE_COMPLETED)
        ));
        assert!(live_session_needs_task(
            false,
            Some("t1"),
            Some(super::super::task::STATE_FAILED)
        ));
        assert!(!live_session_needs_task(
            false,
            Some("t1"),
            Some(super::super::task::STATE_DOWNLOADING)
        ));
        assert!(live_session_needs_task(
            false,
            Some("t1"),
            Some(super::super::task::STATE_PAUSED)
        ));
        assert!(
            !live_session_needs_task(true, Some("t1"), Some(super::super::task::STATE_COMPLETED)),
            "用户停录后同一场不再自动续录"
        );
    }

    #[tokio::test]
    async fn deleting_bound_task_resets_session_for_rerecord() {
        let (_dir, db) = test_db().await;
        let target = insert_target(&db, new_live_target("https://live.bilibili.com/8"))
            .await
            .unwrap();
        let (session, _) = start_live_session(&db, &target.id, Some("主播"))
            .await
            .unwrap();
        attach_session_task(&db, &session.id, "task-del")
            .await
            .unwrap();
        set_session_user_stopped(&db, &target.id, true)
            .await
            .unwrap();

        detach_session_task(&db, "task-del").await.unwrap();
        let active = get_active_session(&db, &target.id).await.unwrap().unwrap();
        assert!(active.task_id.is_none());
        assert_eq!(active.user_stopped, 0);
        assert!(live_session_needs_task(
            active.user_stopped != 0,
            active.task_id.as_deref(),
            None
        ));
    }

    #[tokio::test]
    async fn user_stop_and_live_status_round_trip() {
        let (_dir, db) = test_db().await;
        let target = insert_target(&db, new_live_target("https://live.bilibili.com/9"))
            .await
            .unwrap();
        let (session, _) = start_live_session(&db, &target.id, Some("主播"))
            .await
            .unwrap();
        attach_session_task(&db, &session.id, "task-stop")
            .await
            .unwrap();

        set_session_user_stopped(&db, &target.id, true)
            .await
            .unwrap();
        let stopped = get_active_session_by_task(&db, "task-stop")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stopped.user_stopped, 1);

        attach_session_task(&db, &session.id, "task-again")
            .await
            .unwrap();
        let rebound = get_active_session(&db, &target.id).await.unwrap().unwrap();
        assert_eq!(rebound.task_id.as_deref(), Some("task-again"));
        assert_eq!(rebound.user_stopped, 0);

        set_last_live_status(&db, &target.id, "live").await.unwrap();
        let row = get_target(&db, &target.id).await.unwrap().unwrap();
        assert_eq!(row.last_live_status.as_deref(), Some("live"));
    }
}
