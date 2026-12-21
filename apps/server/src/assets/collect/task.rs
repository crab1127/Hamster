//! `download_tasks` 的 SQL 层（迭代 18 / D-061）。
//!
//! 这里只管「表怎么读写」，不关心进程与状态机的业务判断——
//! 那些在 `runner.rs` 与 `mod.rs` 的 `CollectService` 里。

use crate::{db::Db, utils::now_rfc3339};

pub const STATE_QUEUED: &str = "queued";
pub const STATE_PREPARING: &str = "preparing";
pub const STATE_DOWNLOADING: &str = "downloading";
pub const STATE_PAUSED: &str = "paused";
pub const STATE_COMPLETED: &str = "completed";
pub const STATE_FAILED: &str = "failed";
pub const STATE_CANCELLED: &str = "cancelled";

pub const ENGINE_YTDLP: &str = "ytdlp";
pub const ENGINE_ARIA2: &str = "aria2";
pub const ENGINE_GALLERYDL: &str = "gallerydl";
/// 小文件 / 无 aria2 时的同步 HTTP 直链。
pub const ENGINE_HTTP: &str = "http";
/// 截图任务：PNG 已由建任务时落盘，runner 只需入库。
pub const ENGINE_SCREENSHOT: &str = "screenshot";
/// 直播录制：ffmpeg 按 probe 带回的拉流地址拷流。
pub const ENGINE_FFMPEG: &str = "ffmpeg";

/// 种子任务存放在任务目录里的文件名（相对 `downloads/{task_id}/`）。
pub const TORRENT_SOURCE_NAME: &str = "source.torrent";
/// 截图任务存放在任务目录里的文件名（相对 `downloads/{task_id}/`）。
pub const SCREENSHOT_SOURCE_NAME: &str = "screenshot.png";

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct TaskRow {
    pub id: String,
    pub library_id: String,
    /// 任务类型：direct / ytdlp / gallery_dl / torrent。
    pub kind: String,
    pub source: String,
    pub provider: Option<String>,
    pub video_id: Option<String>,
    pub url: String,
    /// 去掉签名/过期参数后的稳定键，用于任务去重（0003 migration）。
    pub url_key: String,
    /// 创建时带过来的防盗链头，随任务持久化，重启后重试仍可用。
    pub referer: Option<String>,
    pub user_agent: Option<String>,
    /// 原站 Cookie；同样只落这里，不进 DTO / 日志。
    pub cookie: Option<String>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub thumbnail_url: Option<String>,
    pub quality: String,
    /// probe 选定的格式选择器（迭代 23 / D-079），续传与重试都沿用它。
    pub format_id: Option<String>,
    /// 来源解析方式：`direct` / `ytdlp` / `gallerydl` / `torrent`（0004 migration）。
    /// 与 engine 分离：自定义爬虫解析出的地址仍可交给 aria2 下载。
    pub resolver_id: String,
    /// 统一清晰度 id；yt-dlp 任务当前与 format_id 对齐，其余为 `original`。
    pub quality_id: Option<String>,
    /// 未来自定义 Resolver 的私有参数（JSON），阶段 1/2 为空。
    pub resolver_options_json: Option<String>,
    /// 下载引擎：`ytdlp` / `aria2` / `gallerydl` / `http`。
    pub engine: String,
    /// 用户指定的输出文件名（不含目录）。
    pub file_name: Option<String>,
    /// 用户指定的文件类型分类。
    pub file_type: Option<String>,
    /// 用户指定的后缀名（不带点）。
    pub extension: Option<String>,
    /// 种子任务：相对任务目录的种子文件名。
    pub source_path: Option<String>,
    /// 种子任务：选中文件序号（逗号分隔，1 起）。
    pub select_files: Option<String>,
    /// 截图任务：`page` / `region`。
    pub shot_kind: Option<String>,
    /// 直播拉流地址（probe 带回，0010 migration）。
    pub stream_url: Option<String>,
    /// 直播拉流协议：`https` / `m3u8`。
    pub stream_protocol: Option<String>,
    pub state: String,
    pub progress: f64,
    pub bytes_downloaded: i64,
    pub bytes_total: i64,
    pub error_message: Option<String>,
    pub file_path: Option<String>,
    pub asset_id: Option<String>,
    #[allow(dead_code)]
    pub attempts: i64,
    pub created_at: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

/// 新建任务的入参。`id` 由调用方生成（`Uuid::now_v7`，与其它表一致）。
pub struct NewTask {
    pub id: String,
    pub library_id: String,
    pub kind: String,
    pub source: String,
    pub provider: Option<String>,
    pub video_id: Option<String>,
    pub url: String,
    pub url_key: String,
    pub referer: Option<String>,
    pub user_agent: Option<String>,
    pub cookie: Option<String>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub thumbnail_url: Option<String>,
    pub quality: String,
    pub format_id: Option<String>,
    pub resolver_id: String,
    pub quality_id: Option<String>,
    pub resolver_options_json: Option<String>,
    pub engine: String,
    pub file_name: Option<String>,
    pub file_type: Option<String>,
    pub extension: Option<String>,
    pub source_path: Option<String>,
    pub select_files: Option<String>,
    pub shot_kind: Option<String>,
    pub stream_url: Option<String>,
    pub stream_protocol: Option<String>,
}

pub async fn insert(db: &Db, task: NewTask) -> anyhow::Result<TaskRow> {
    db.write(move |pool| async move {
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO download_tasks
                 (id, library_id, kind, source, provider, video_id, url, url_key, referer,
                  user_agent, cookie, title, uploader, duration_ms, thumbnail_url, quality, format_id,
                  engine, file_name, file_type, extension, source_path, select_files, shot_kind,
                  resolver_id, quality_id, resolver_options_json, stream_url, stream_protocol,
                  state, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
        )
        .bind(&task.id)
        .bind(&task.library_id)
        .bind(&task.kind)
        .bind(&task.source)
        .bind(&task.provider)
        .bind(&task.video_id)
        .bind(&task.url)
        .bind(&task.url_key)
        .bind(&task.referer)
        .bind(&task.user_agent)
        .bind(&task.cookie)
        .bind(&task.title)
        .bind(&task.uploader)
        .bind(task.duration_ms)
        .bind(&task.thumbnail_url)
        .bind(&task.quality)
        .bind(&task.format_id)
        .bind(&task.engine)
        .bind(&task.file_name)
        .bind(&task.file_type)
        .bind(&task.extension)
        .bind(&task.source_path)
        .bind(&task.select_files)
        .bind(&task.shot_kind)
        .bind(&task.resolver_id)
        .bind(&task.quality_id)
        .bind(&task.resolver_options_json)
        .bind(&task.stream_url)
        .bind(&task.stream_protocol)
        .bind(&now)
        .bind(&now)
        .execute(&pool)
        .await?;

        let row = sqlx::query_as::<_, TaskRow>("SELECT * FROM download_tasks WHERE id = ?")
            .bind(&task.id)
            .fetch_one(&pool)
            .await?;
        Ok(row)
    })
    .await
}

/// 按稳定 URL 键找尚未终结的任务：签名 URL 每次都变，按原 URL 查等于没去重。
pub async fn find_active_by_key(
    db: &Db,
    library_id: &str,
    url_key: &str,
) -> anyhow::Result<Option<TaskRow>> {
    let row = sqlx::query_as::<_, TaskRow>(
        "SELECT * FROM download_tasks
         WHERE library_id = ? AND url_key = ?
           AND state NOT IN ('completed', 'failed', 'cancelled')
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(library_id)
    .bind(url_key)
    .fetch_optional(db.pool())
    .await?;
    Ok(row)
}

/// 迁移后的旧行 `url_key` 只是原 URL；启动时按纯函数重写，剥掉签名参数。
pub async fn backfill_url_keys(db: &Db) -> anyhow::Result<usize> {
    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT id, url FROM download_tasks WHERE url_key = '' AND url <> ''",
    )
    .fetch_all(db.pool())
    .await?;
    for (id, url) in &rows {
        let key = download::stable_url_key(url);
        if key.is_empty() {
            continue;
        }
        sqlx::query("UPDATE download_tasks SET url_key = ? WHERE id = ?")
            .bind(key)
            .bind(id)
            .execute(db.pool())
            .await?;
    }
    Ok(rows.len())
}

/// 新任务在前（列表页要看最近的）。
pub async fn list(db: &Db, limit: i64) -> anyhow::Result<Vec<TaskRow>> {
    let rows = sqlx::query_as::<_, TaskRow>(
        "SELECT * FROM download_tasks ORDER BY created_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(db.pool())
    .await?;
    Ok(rows)
}

/// 启动恢复后仍停在暂停的直播任务。
pub async fn list_paused_live(db: &Db) -> anyhow::Result<Vec<TaskRow>> {
    let rows = sqlx::query_as::<_, TaskRow>(
        "SELECT * FROM download_tasks WHERE kind = 'live' AND state = 'paused'",
    )
    .fetch_all(db.pool())
    .await?;
    Ok(rows)
}

pub async fn get(db: &Db, id: &str) -> anyhow::Result<Option<TaskRow>> {
    let row = sqlx::query_as::<_, TaskRow>("SELECT * FROM download_tasks WHERE id = ?")
        .bind(id)
        .fetch_optional(db.pool())
        .await?;
    Ok(row)
}

/// 取下一个排队任务并**原子地**转成 `preparing`。
///
/// 领取顺序：先按来源订阅的优先级（`watch_targets.priority`，越大越优先），
/// 同优先级按创建时间先进先出；没有关联订阅的任务（手动下载等）按 0 处理。
/// 已禁用的订阅（`enabled = 0`）同样按 0 处理，「暂停」= 让路，不占优先权。
/// 优先级只影响「谁先拿到下一个并发空位」，不会抢占已在执行的任务。
///
/// 返回 `None` 表示队列空了。`Db::write` 是串行写，条件更新再兜一层，
/// 保证同一个任务不会被两个调度循环同时领走。
pub async fn claim_next_queued(db: &Db) -> anyhow::Result<Option<TaskRow>> {
    db.write(|pool| async move {
        let candidate = sqlx::query_as::<_, TaskRow>(
            "SELECT t.* FROM download_tasks t
             LEFT JOIN watch_targets w ON w.id = t.watch_target_id
             WHERE t.state = 'queued'
             ORDER BY CASE WHEN w.enabled = 1 THEN w.priority ELSE 0 END DESC, t.created_at ASC
             LIMIT 1",
        )
        .fetch_optional(&pool)
        .await?;

        let Some(row) = candidate else {
            return Ok(None);
        };

        let now = now_rfc3339();
        let result = sqlx::query(
            "UPDATE download_tasks
             SET state = 'preparing', started_at = ?, updated_at = ?, attempts = attempts + 1
             WHERE id = ? AND state = 'queued'",
        )
        .bind(&now)
        .bind(&now)
        .bind(&row.id)
        .execute(&pool)
        .await?;

        if result.rows_affected() == 0 {
            return Ok(None);
        }

        let claimed = sqlx::query_as::<_, TaskRow>("SELECT * FROM download_tasks WHERE id = ?")
            .bind(&row.id)
            .fetch_one(&pool)
            .await?;
        Ok(Some(claimed))
    })
    .await
}

/// 只改状态（可同时清错误）。不动进度。
///
/// 进入 `completed` / `cancelled` 时顺手清空 `cookie`：任务已结束且不能再继续
/// （`failed` 还可以 `requeue` 重试，所以失败保留）。Cookie 不留在库里当长期明文。
pub async fn set_state(db: &Db, id: &str, state: &str, clear_error: bool) -> anyhow::Result<()> {
    let id = id.to_string();
    let state = state.to_string();
    let finished = matches!(
        state.as_str(),
        STATE_COMPLETED | STATE_FAILED | STATE_CANCELLED
    );
    let clear_cookie = matches!(state.as_str(), STATE_COMPLETED | STATE_CANCELLED);
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let sql = match (clear_error, finished) {
            (true, true) => {
                "UPDATE download_tasks
                 SET state = ?, error_message = NULL, updated_at = ?, finished_at = ?
                 WHERE id = ?"
            }
            (true, false) => {
                "UPDATE download_tasks
                 SET state = ?, error_message = NULL, updated_at = ?
                 WHERE id = ?"
            }
            (false, true) => {
                "UPDATE download_tasks
                 SET state = ?, updated_at = ?, finished_at = ?
                 WHERE id = ?"
            }
            (false, false) => "UPDATE download_tasks SET state = ?, updated_at = ? WHERE id = ?",
        };

        let mut query = sqlx::query(sql).bind(&state).bind(&now);
        if finished {
            query = query.bind(&now);
        }
        query.bind(&id).execute(&pool).await?;
        if clear_cookie {
            sqlx::query("UPDATE download_tasks SET cookie = NULL WHERE id = ?")
                .bind(&id)
                .execute(&pool)
                .await?;
        }
        Ok(())
    })
    .await
}

pub async fn fail(db: &Db, id: &str, message: &str) -> anyhow::Result<()> {
    let id = id.to_string();
    let message = message.to_string();
    db.write(move |pool| async move {
        let now = now_rfc3339();
        sqlx::query(
            "UPDATE download_tasks
             SET state = 'failed', error_message = ?, updated_at = ?, finished_at = ?
             WHERE id = ?",
        )
        .bind(&message)
        .bind(&now)
        .bind(&now)
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 完成：写最终路径与入库后的素材 id。`note` 用于「下载成功但没入库」这类情况。
/// 完成即清空 `cookie`（不再需要，也不留长期明文）。
pub async fn complete(
    db: &Db,
    id: &str,
    file_path: &str,
    asset_id: Option<&str>,
    note: Option<&str>,
) -> anyhow::Result<()> {
    let id = id.to_string();
    let file_path = file_path.to_string();
    let asset_id = asset_id.map(str::to_string);
    let note = note.map(str::to_string);
    db.write(move |pool| async move {
        let now = now_rfc3339();
        sqlx::query(
            "UPDATE download_tasks
             SET state = 'completed', progress = 1.0, file_path = ?, asset_id = ?,
                 error_message = ?, cookie = NULL, updated_at = ?, finished_at = ?
             WHERE id = ?",
        )
        .bind(&file_path)
        .bind(&asset_id)
        .bind(&note)
        .bind(&now)
        .bind(&now)
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
}

/// 批量落直播已录时长。只升不降，避免进度回写把已录时长盖掉。
pub async fn save_durations(db: &Db, updates: Vec<(String, i64)>) -> anyhow::Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let mut tx = pool.begin().await?;
        for (id, duration_ms) in updates {
            sqlx::query(
                "UPDATE download_tasks
                 SET duration_ms = MAX(COALESCE(duration_ms, 0), ?), updated_at = ?
                 WHERE id = ?",
            )
            .bind(duration_ms)
            .bind(&now)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    })
    .await
}

/// 批量落进度。用一条事务包住，避免每个任务一次写事务。
pub async fn save_progress(db: &Db, updates: Vec<(String, f64, i64, i64)>) -> anyhow::Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let mut tx = pool.begin().await?;
        for (id, progress, downloaded, total) in updates {
            sqlx::query(
                "UPDATE download_tasks
                 SET progress = ?, bytes_downloaded = ?, bytes_total = ?, updated_at = ?
                 WHERE id = ?",
            )
            .bind(progress)
            .bind(downloaded)
            .bind(total)
            .bind(&now)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    })
    .await
}

/// 继续下载：`paused` / `failed` → `queued`。状态不对返回 `false`。
pub async fn requeue(db: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_string();
    db.write(move |pool| async move {
        let now = now_rfc3339();
        let result = sqlx::query(
            "UPDATE download_tasks
             SET state = 'queued', error_message = NULL, finished_at = NULL, updated_at = ?
             WHERE id = ? AND state IN ('paused', 'failed')",
        )
        .bind(&now)
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected() > 0)
    })
    .await
}

/// 删除记录。正在跑的不让删（调用方先取消）。
pub async fn remove(db: &Db, id: &str) -> anyhow::Result<bool> {
    let id = id.to_string();
    db.write(move |pool| async move {
        let result = sqlx::query(
            "DELETE FROM download_tasks
             WHERE id = ? AND state NOT IN ('preparing', 'downloading')",
        )
        .bind(&id)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected() > 0)
    })
    .await
}

/// 任务的最终输出文件名（直链 / HTTP / 种子单文件用）。
///
/// 优先级：用户指定 `file_name` > `title` > URL basename；
/// 后缀以 `extension` 为准，缺省时沿用名字里已有的后缀或从 URL 推断。
pub fn output_name(row: &TaskRow) -> String {
    let title = row
        .title
        .as_deref()
        .filter(|title| !title.trim().is_empty());
    let mut name = match row
        .file_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        Some(raw) => download::sanitize_filename(raw),
        None => download::filename_hint(&row.url, title),
    };

    let has_ext = std::path::Path::new(&name)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some();
    let target_ext = row
        .extension
        .as_deref()
        .map(str::trim)
        .filter(|ext| !ext.is_empty())
        .map(|ext| ext.trim_start_matches('.').to_ascii_lowercase())
        .or_else(|| {
            if has_ext {
                None
            } else {
                download::url_extension(&row.url)
            }
        });
    if let Some(ext) = target_ext {
        let stem = std::path::Path::new(&name)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|stem| !stem.is_empty())
            .unwrap_or(&name)
            .to_string();
        name = format!("{stem}.{ext}");
    }

    if name.is_empty() || name == "_" {
        "download.bin".to_string()
    } else {
        name
    }
}

/// yt-dlp 的用户自定义输出模板：`-o` 只接受相对文件名（不含目录）。
pub fn ytdlp_output_template(row: &TaskRow) -> Option<String> {
    let raw = row.file_name.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    let sanitized = download::sanitize_filename(raw).replace('%', "%%");
    let stem = std::path::Path::new(&sanitized)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or(&sanitized);
    Some(format!("{stem}.%(ext)s"))
}

/// 种子任务选中的文件序号（1 起）；空 = 全部。
pub fn select_files(row: &TaskRow) -> Vec<u32> {
    row.select_files
        .as_deref()
        .map(|raw| {
            raw.split(',')
                .filter_map(|part| part.trim().parse::<u32>().ok())
                .filter(|index| *index > 0)
                .collect()
        })
        .unwrap_or_default()
}

/// 进程被杀时残留的 `preparing` / `downloading` 收回成 `paused`。
///
/// 与 D-021「残留 running 记一次尝试」不同：下载有 `.part`，恢复零成本，
/// 所以这里**不**记失败，只标成可继续。
pub async fn recover_stale(db: &Db) -> anyhow::Result<u64> {
    db.write(|pool| async move {
        let now = now_rfc3339();
        let result = sqlx::query(
            "UPDATE download_tasks
             SET state = 'paused', error_message = '服务重启，已暂停（点继续可接着下载）',
                 updated_at = ?
             WHERE state IN ('preparing', 'downloading')",
        )
        .bind(&now)
        .execute(&pool)
        .await?;
        Ok(result.rows_affected())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(url: &str) -> TaskRow {
        TaskRow {
            id: "id".into(),
            library_id: "lib".into(),
            kind: "direct".into(),
            source: "url".into(),
            provider: None,
            video_id: None,
            url: url.into(),
            url_key: download::stable_url_key(url),
            referer: None,
            user_agent: None,
            cookie: None,
            title: None,
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            quality: "best".into(),
            format_id: None,
            resolver_id: "direct".into(),
            quality_id: Some("original".into()),
            resolver_options_json: None,
            engine: ENGINE_ARIA2.into(),
            file_name: None,
            file_type: None,
            extension: None,
            source_path: None,
            select_files: None,
            shot_kind: None,
            stream_url: None,
            stream_protocol: None,
            state: STATE_QUEUED.into(),
            progress: 0.0,
            bytes_downloaded: 0,
            bytes_total: 0,
            error_message: None,
            file_path: None,
            asset_id: None,
            attempts: 0,
            created_at: "t".into(),
            updated_at: "t".into(),
            started_at: None,
            finished_at: None,
        }
    }

    #[test]
    fn output_name_respects_user_overrides() {
        let mut task = row("https://cdn.example.com/files/a%20b.pdf?x=1");
        assert_eq!(output_name(&task), "a b.pdf");

        task.title = Some("我的视频".into());
        assert_eq!(output_name(&task), "我的视频.pdf");

        task.file_name = Some("自定义 名字".into());
        assert_eq!(
            output_name(&task),
            "自定义 名字.pdf",
            "缺后缀时沿用 URL 后缀"
        );

        task.extension = Some(".MP4".into());
        assert_eq!(output_name(&task), "自定义 名字.mp4", "显式后缀覆盖");

        task.file_name = Some("already.mp4".into());
        task.extension = None;
        assert_eq!(output_name(&task), "already.mp4");
    }

    #[test]
    fn ytdlp_template_sanitizes_and_escapes_percent() {
        let mut task = row("https://www.bilibili.com/video/BV1xx");
        task.file_name = Some("a/b:c%100.mp4".into());
        assert_eq!(
            ytdlp_output_template(&task).as_deref(),
            Some("a_b_c%%100.%(ext)s")
        );
    }

    #[test]
    fn select_files_parses_csv() {
        let mut task = row("https://x");
        assert!(select_files(&task).is_empty());
        task.select_files = Some("3,1,2".into());
        assert_eq!(select_files(&task), vec![3, 1, 2]);
    }

    fn queued_task(id: &str, url: &str) -> NewTask {
        NewTask {
            id: id.into(),
            library_id: "lib1".into(),
            kind: "ytdlp".into(),
            source: "url".into(),
            provider: None,
            video_id: None,
            url: url.into(),
            url_key: download::stable_url_key(url),
            referer: None,
            user_agent: None,
            cookie: None,
            title: Some(format!("任务 {id}")),
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            quality: "best".into(),
            format_id: None,
            resolver_id: "ytdlp".into(),
            quality_id: None,
            resolver_options_json: None,
            engine: ENGINE_YTDLP.into(),
            file_name: None,
            file_type: None,
            extension: None,
            source_path: None,
            select_files: None,
            shot_kind: None,
            stream_url: None,
            stream_protocol: None,
        }
    }

    fn live_target(url: &str) -> crate::assets::collect::watch::NewWatchTarget {
        crate::assets::collect::watch::NewWatchTarget {
            kind: crate::assets::collect::watch::KIND_LIVE.to_string(),
            resolver_id: "ytdlp".to_string(),
            source_url: url.to_string(),
            url_key: download::stable_url_key(url),
            canonical_id: String::new(),
            title: Some("直播间".to_string()),
            library_id: "lib1".to_string(),
            quality_id: None,
            format_id: None,
            headers_json: None,
            interval_seconds: 300,
            priority: 0,
        }
    }

    #[tokio::test]
    async fn claim_orders_by_watch_priority_then_created_at() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("global connect");

        let watch = crate::assets::collect::watch::insert_target;
        let normal = watch(&db, live_target("https://live.bilibili.com/1"))
            .await
            .expect("insert normal target");
        let high = watch(&db, live_target("https://live.bilibili.com/2"))
            .await
            .expect("insert high target");
        crate::assets::collect::watch::set_priority(&db, &high.id, 10)
            .await
            .expect("set priority");

        // 无关联订阅的手动任务：按优先级 0 处理，且创建最早。
        let manual = insert(&db, queued_task("manual", "https://cdn.example.com/a.mp4"))
            .await
            .expect("insert manual");
        // 普通优先级直播任务：早于高优先级任务创建。
        let normal_task = insert(
            &db,
            queued_task("normal", "https://www.bilibili.com/video/BV1normal"),
        )
        .await
        .expect("insert normal task");
        crate::assets::collect::watch::link_task(&db, &normal_task.id, &normal.id, "live:normal")
            .await
            .expect("link normal");
        // 高优先级直播任务：最晚创建，仍应最先被领取。
        let high_task = insert(
            &db,
            queued_task("high", "https://www.bilibili.com/video/BV1high"),
        )
        .await
        .expect("insert high task");
        crate::assets::collect::watch::link_task(&db, &high_task.id, &high.id, "live:high")
            .await
            .expect("link high");
        // 已禁用的订阅：优先级再高也按 0 处理（暂停 = 让路）。
        let disabled = watch(&db, live_target("https://live.bilibili.com/3"))
            .await
            .expect("insert disabled target");
        crate::assets::collect::watch::set_priority(&db, &disabled.id, 50)
            .await
            .expect("set disabled priority");
        crate::assets::collect::watch::set_enabled(&db, &disabled.id, false)
            .await
            .expect("disable target");
        let disabled_task = insert(
            &db,
            queued_task("disabled", "https://www.bilibili.com/video/BV1disabled"),
        )
        .await
        .expect("insert disabled task");
        crate::assets::collect::watch::link_task(
            &db,
            &disabled_task.id,
            &disabled.id,
            "live:disabled",
        )
        .await
        .expect("link disabled");

        // 显式错开创建时间，确保 FIFO 顺序为 manual → normal → disabled。
        for (id, at) in [
            (&manual.id, "2026-01-01T00:00:00Z"),
            (&normal_task.id, "2026-01-01T00:01:00Z"),
            (&high_task.id, "2026-01-01T00:02:00Z"),
            (&disabled_task.id, "2026-01-01T00:03:00Z"),
        ] {
            sqlx::query("UPDATE download_tasks SET created_at = ? WHERE id = ?")
                .bind(at)
                .bind(id)
                .execute(db.pool())
                .await
                .expect("set created_at");
        }

        let first = claim_next_queued(&db).await.expect("claim").expect("task");
        assert_eq!(first.id, high_task.id, "高优先级订阅的任务先领取");
        let second = claim_next_queued(&db).await.expect("claim").expect("task");
        assert_eq!(
            second.id, manual.id,
            "无订阅任务按 0，比普通订阅任务创建更早则先领"
        );
        let third = claim_next_queued(&db).await.expect("claim").expect("task");
        assert_eq!(third.id, normal_task.id);
        let fourth = claim_next_queued(&db).await.expect("claim").expect("task");
        assert_eq!(
            fourth.id, disabled_task.id,
            "禁用订阅按 0 处理且最后创建，排在最后"
        );
        assert!(claim_next_queued(&db).await.expect("claim").is_none());
    }
}
