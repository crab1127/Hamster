//! 订阅调度（Step 4）：扫描到期的播放列表，发现新条目即入队。
//!
//! 设计原则：
//! - 调度循环只在进程里跑，状态全部落 `watch_targets` / `watch_entries`，重启可续。
//! - 「发现」与「入队」分离：枚举只写 watch_entries，真正下载统一走 CollectService::create。
//! - 失败退避：连续失败次数翻倍检查间隔，上限 6 小时；成功清零。
//! - 单轮串行处理目标，避免一个慢列表拖垮全部；并发留给下载闸门。

use std::time::Duration;

use hdm_resolver::{LiveStatus, ResolverContext, ResolverRequest, RESOLVER_YTDLP};
use model_runtime::ToolId;
use time::OffsetDateTime;

use crate::db::Db;
use crate::error::ApiError;

use super::{watch, CollectService};

/// 调度器轮询间隔：即使没有到期的目标，也每 30 秒醒一次看有没有新订阅。
pub const TICK_INTERVAL: Duration = Duration::from_secs(30);
/// 设置页「播放列表订阅默认检查间隔」的 key（秒）。
/// 默认值镜像 `settings_api::DEFINITIONS`，两处必须同步。
pub const PLAYLIST_INTERVAL_SETTING: &str = "collect.playlist_interval_seconds";
/// 设置页「直播间默认检查间隔」的 key（秒）。
/// 默认值镜像 `settings_api::DEFINITIONS`，两处必须同步。
pub const LIVE_INTERVAL_SETTING: &str = "collect.live_interval_seconds";
/// 播放列表订阅默认检查间隔兜底值（设置缺失 / 非法时用）：60 分钟。
pub const DEFAULT_INTERVAL_SECS: i64 = 3600;
/// 直播间默认检查间隔兜底值：5 分钟。开播延迟最多几分钟，比列表监听更频繁。
pub const DEFAULT_LIVE_INTERVAL_SECS: i64 = 300;
/// 退避上限：6 小时。
const MAX_BACKOFF_SECS: i64 = 6 * 3600;

/// 新增订阅未显式指定间隔时的默认值：优先读设置页配置，缺失 / 非法时回落常量。
///
/// 每次创建订阅时现读，设置页改完立即作用于下一个新订阅；已有订阅保留各自的
/// `interval_seconds`（可能被用户单独改过），不会被追溯覆盖。
pub async fn default_interval_seconds(db: &Db, live: bool) -> i64 {
    let (key, fallback) = if live {
        (LIVE_INTERVAL_SETTING, DEFAULT_LIVE_INTERVAL_SECS)
    } else {
        (PLAYLIST_INTERVAL_SETTING, DEFAULT_INTERVAL_SECS)
    };
    let configured: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?")
            .bind(key)
            .fetch_optional(db.pool())
            .await
            .ok()
            .flatten();
    configured
        .and_then(|raw| raw.trim().parse::<i64>().ok())
        .filter(|seconds| *seconds >= 60)
        .unwrap_or(fallback)
}

/// 计算下一次检查的等待秒数。
///
/// 成功（failures=0）返回基础间隔；失败按 `base * 2^failures` 指数退避并封顶。
pub fn backoff_seconds(base: i64, consecutive_failures: i64) -> i64 {
    let base = base.max(60);
    if consecutive_failures <= 0 {
        return base;
    }
    let shifts = consecutive_failures.min(12) as u32;
    base.saturating_mul(1_i64 << shifts)
        .clamp(base, MAX_BACKOFF_SECS)
}

fn parse_rfc3339(value: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(value, &time::format_description::well_known::Rfc3339).ok()
}

/// 目标是否到期：从未检查过 → 立即；否则 last_checked_at + 退避间隔已过。
pub fn is_due(row: &watch::WatchTargetRow, now: OffsetDateTime) -> bool {
    if row.enabled == 0 {
        return false;
    }
    let Some(last) = row.last_checked_at.as_deref().and_then(parse_rfc3339) else {
        return true;
    };
    let wait = backoff_seconds(row.interval_seconds, row.consecutive_failures);
    now >= last + Duration::from_secs(wait as u64)
}

impl CollectService {
    /// 启动订阅调度循环。由 `start()` 调用，随进程生命周期运行。
    pub fn start_watch_scheduler(self: &std::sync::Arc<Self>) {
        let svc = std::sync::Arc::clone(self);
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(TICK_INTERVAL);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticker.tick().await;
                if let Err(error) = svc.scan_due_targets().await {
                    tracing::warn!(error = %format!("{error:#}"), "订阅调度扫描失败");
                }
            }
        });
    }

    /// 扫描所有到期目标（播放列表 + 直播间），逐个检查。单个失败不影响其它目标。
    pub async fn scan_due_targets(self: &std::sync::Arc<Self>) -> anyhow::Result<()> {
        let targets = watch::list_targets(&self.global, None).await?;
        let now = OffsetDateTime::now_utc();
        let mut any_queued = false;
        for target in targets.into_iter().filter(|row| is_due(row, now)) {
            let id = target.id.clone();
            if target.kind == watch::KIND_LIVE {
                match self.check_live_target(&id).await {
                    Ok(outcome) if outcome.started => {
                        any_queued = true;
                        tracing::info!(target_id = %id, "直播间开播，已自动创建录制任务");
                    }
                    Ok(_) => {}
                    // check_live_target 内部已记录 last_error / 退避计数，这里只记日志。
                    Err(error) => {
                        tracing::warn!(target_id = %id, error = %format!("{error:#}"), "直播间检查失败");
                    }
                }
                continue;
            }
            match self.check_playlist_target(&id).await {
                Ok(new_entries) if new_entries > 0 => {
                    any_queued = true;
                    tracing::info!(target_id = %id, new_entries, "订阅发现新条目并已入队");
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(target_id = %id, error = %format!("{error:#}"), "订阅检查失败");
                    let _ = watch::finish_check(&self.global, &id, Some(&truncate_error(&error))).await;
                }
            }
        }
        if any_queued {
            self.pump();
        }
        Ok(())
    }

    /// 手动「立即检查」也走这里，忽略到期判断。
    pub async fn check_playlist_target(&self, target_id: &str) -> anyhow::Result<usize> {
        let target = watch::get_target(&self.global, target_id)
            .await?
            .ok_or_else(|| anyhow::anyhow!("订阅不存在: {target_id}"))?;
        if target.kind != watch::KIND_PLAYLIST {
            anyhow::bail!("该订阅不是播放列表类型");
        }

        let ctx = ResolverContext {
            ytdlp: self.tools.executable(ToolId::YtDlp),
            gallerydl: self.tools.executable(ToolId::GalleryDl),
            ..Default::default()
        };
        let headers = parse_headers(target.headers_json.as_deref());
        let request = ResolverRequest {
            url: target.source_url.clone(),
            headers,
            remote: None,
        };
        let resolver_id = if target.resolver_id.trim().is_empty() {
            Some(RESOLVER_YTDLP)
        } else {
            Some(target.resolver_id.as_str())
        };

        let entries = self
            .resolvers
            .list_playlist(&ctx, &request, resolver_id)
            .await
            .map_err(|error| anyhow::anyhow!(error.to_string()))?;

        // 先原子记录，拿回真正的新条目；重复条目不会入队。
        let fresh = watch::track_entries(&self.global, target_id, &entries).await?;
        let mut queued = 0usize;
        for entry in &fresh {
            let selection = hdm_api_contract::YtdlpSelection {
                url: entry.entry_url.clone(),
                quality: None,
                format_id: target.format_id.clone(),
                title: entry.title.clone(),
                uploader: None,
                duration_ms: None,
                thumbnail_url: None,
                provider: None,
                is_live: false,
                options: hdm_api_contract::TaskOptions {
                    library_id: Some(target.library_id.clone()),
                    file_name: None,
                    file_type: None,
                    extension: None,
                    referer: None,
                    user_agent: None,
                    cookie: None,
                },
            };
            match self
                .create(hdm_api_contract::CreateTaskRequest::Ytdlp(selection))
                .await
            {
                Ok(dto) => {
                    // 绑定来源订阅：队列领取按 watch_targets.priority 排序，订阅任务必须带 watch_target_id。
                    let _ = watch::link_task(&self.global, &dto.id, target_id, &entry.entry_key).await;
                    let _ = watch::mark_entry(&self.global, &entry.id, watch::ENTRY_QUEUED, Some(&dto.id)).await;
                    queued += 1;
                }
                Err(error) => {
                    tracing::warn!(entry = %entry.entry_key, error = %format!("{error:#}"), "订阅条目入队失败");
                    let _ = watch::mark_entry(
                        &self.global,
                        &entry.id,
                        watch::ENTRY_FAILED,
                        Some(&error.to_string()),
                    )
                    .await;
                }
            }
        }

        // create() 内部已通过 emit_task 发了 SSE；pump 交给调用方（需要有 Arc<Self>）。
        let _ = watch::finish_check(&self.global, target_id, None).await;
        Ok(queued)
    }

    /// 检查一个直播间目标：开播则复用/新建场次并自动创建录制任务。
    ///
    /// 去重关键：同一场直播只允许一个活跃场次（DB 部分唯一索引兜底），
    /// 活跃场次已有 task_id 时不会再次建任务；进程重启后也沿用它。
    /// 无论成功失败，本方法自己负责写 `finish_check`（失败退避 + last_error）。
    pub async fn check_live_target(&self, target_id: &str) -> anyhow::Result<LiveCheckOutcome> {
        let target = watch::get_target(&self.global, target_id)
            .await?
            .ok_or_else(|| anyhow::anyhow!("订阅不存在: {target_id}"))?;
        if target.kind != watch::KIND_LIVE {
            anyhow::bail!("该订阅不是直播间类型");
        }

        let ctx = ResolverContext {
            ytdlp: self.tools.executable(ToolId::YtDlp),
            gallerydl: self.tools.executable(ToolId::GalleryDl),
            ..Default::default()
        };
        let request = ResolverRequest {
            url: target.source_url.clone(),
            headers: parse_headers(target.headers_json.as_deref()),
            remote: None,
        };
        let resolver_id = if target.resolver_id.trim().is_empty() {
            Some(RESOLVER_YTDLP)
        } else {
            Some(target.resolver_id.as_str())
        };

        let status = match self
            .resolvers
            .check_live(&ctx, &request, resolver_id)
            .await
        {
            Ok(status) => status,
            Err(error) => {
                let message = error.to_string();
                let _ = watch::finish_check(&self.global, target_id, Some(&truncate_text(&message))).await;
                return Err(anyhow::anyhow!(message));
            }
        };

        match status {
            LiveStatus::Live => {
                let (session, inserted) =
                    watch::start_live_session(&self.global, target_id, target.title.as_deref()).await?;
                let mut started = false;

                if session.task_id.is_none() {
                    let selection = hdm_api_contract::YtdlpSelection {
                        url: target.source_url.clone(),
                        quality: None,
                        format_id: target.format_id.clone(),
                        title: target
                            .title
                            .clone()
                            .or_else(|| session.title.clone()),
                        uploader: None,
                        duration_ms: None,
                        thumbnail_url: None,
                        provider: None,
                        // 字段由本函数自己绑定场次与任务，不再触发「建任务自动登记直播间」。
                        is_live: false,
                        options: hdm_api_contract::TaskOptions {
                            library_id: Some(target.library_id.clone()),
                            file_name: None,
                            file_type: None,
                            extension: None,
                            referer: None,
                            user_agent: None,
                            cookie: None,
                        },
                    };
                    match self
                        .create(hdm_api_contract::CreateTaskRequest::Ytdlp(selection))
                        .await
                    {
                        Ok(dto) => {
                            watch::attach_session_task(&self.global, &session.id, &dto.id).await?;
                            let _ = watch::link_task(
                                &self.global,
                                &dto.id,
                                target_id,
                                &session.session_key,
                            )
                            .await;
                            started = true;
                        }
                        Err(error) => {
                            // 本次新建的场次没建成任务：关掉它，下次开播检查还能重新尝试；
                            // 若沿用旧场次则保留，等下次检查补建任务。
                            if inserted {
                                let _ = watch::end_active_session(&self.global, target_id).await;
                            }
                            let message = error.to_string();
                            let _ = watch::finish_check(&self.global, target_id, Some(&truncate_text(&message))).await;
                            return Err(anyhow::anyhow!(message));
                        }
                    }
                } else {
                    // 同一场直播：只刷新「最近仍在播」时间，绝不重复建任务。
                    let _ = watch::touch_session(&self.global, &session.id).await;
                }

                let _ = watch::finish_check(&self.global, target_id, None).await;
                Ok(LiveCheckOutcome {
                    status,
                    started,
                    session_id: Some(session.id),
                })
            }
            LiveStatus::Upcoming => {
                // 预告还没开播：不建场次、不建任务，等下一次轮询。
                let _ = watch::finish_check(&self.global, target_id, None).await;
                Ok(LiveCheckOutcome {
                    status,
                    started: false,
                    session_id: None,
                })
            }
            LiveStatus::NotLive | LiveStatus::Ended => {
                // 直播结束：关闭活跃场次；下一场开播会创建新场次并重新录制。
                let _ = watch::end_active_session(&self.global, target_id).await?;
                let _ = watch::finish_check(&self.global, target_id, None).await;
                Ok(LiveCheckOutcome {
                    status,
                    started: false,
                    session_id: None,
                })
            }
            LiveStatus::Unknown => {
                let message = "无法识别直播间状态";
                let _ = watch::finish_check(&self.global, target_id, Some(message)).await;
                Err(anyhow::anyhow!(message))
            }
        }
    }
}

/// 一次直播间检查的结果，供 API 返回与日志使用。
#[derive(Debug, Clone)]
pub struct LiveCheckOutcome {
    pub status: LiveStatus,
    /// 本次检查是否新建了录制任务。
    pub started: bool,
    /// 当前活跃场次 id（仅开播时有）。
    pub session_id: Option<String>,
}

/// 从 JSON 数组还原请求头；坏数据当没有，不让一条脏记录拖垮调度。
fn parse_headers(raw: Option<&str>) -> Vec<(String, String)> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<(String, String)>>(raw).unwrap_or_default()
}

fn truncate_error(error: &anyhow::Error) -> String {
    let message = api_error_message(error);
    truncate_text(&message)
}

fn truncate_text(message: &str) -> String {
    message.chars().take(500).collect()
}

fn api_error_message(error: &anyhow::Error) -> String {
    // ApiError 是 anyhow 的下游，downcast 回来拿用户可读文案。
    match error.downcast_ref::<ApiError>() {
        Some(api) => api.to_string(),
        None => format!("{error:#}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_grows_exponentially_and_caps() {
        assert_eq!(backoff_seconds(1800, 0), 1800);
        assert_eq!(backoff_seconds(1800, 1), 3600);
        assert_eq!(backoff_seconds(1800, 2), 7200);
        assert_eq!(backoff_seconds(1800, 3), 14400);
        assert_eq!(backoff_seconds(1800, 99), MAX_BACKOFF_SECS);
        assert_eq!(backoff_seconds(10, 0), 60, "基础间隔有下限");
        assert_eq!(backoff_seconds(10, 1), 120, "下限之上再翻倍");
    }

    #[test]
    fn parse_headers_ignores_broken_json() {
        assert!(parse_headers(None).is_empty());
        assert!(parse_headers(Some("not json")).is_empty());
        let parsed = parse_headers(Some(r#"[["Cookie","a=b"],["Referer","https://x"]]"#));
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].0, "Cookie");
    }

    #[tokio::test]
    async fn default_interval_reads_settings_and_falls_back() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("global connect");
        // 未配置时用兜底常量（与设置页默认值一致）。
        assert_eq!(default_interval_seconds(&db, false).await, DEFAULT_INTERVAL_SECS);
        assert_eq!(default_interval_seconds(&db, true).await, DEFAULT_LIVE_INTERVAL_SECS);

        for (key, value) in [
            (PLAYLIST_INTERVAL_SETTING, "7200"),
            (LIVE_INTERVAL_SETTING, "600"),
        ] {
            sqlx::query(
                "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, '2026-01-01T00:00:00Z')",
            )
            .bind(key)
            .bind(value)
            .execute(db.pool())
            .await
            .expect("insert setting");
        }
        assert_eq!(default_interval_seconds(&db, false).await, 7200);
        assert_eq!(default_interval_seconds(&db, true).await, 600);

        // 低于 60 秒的脏值回落兜底常量。
        sqlx::query("UPDATE app_settings SET value = '10' WHERE key = ?")
            .bind(LIVE_INTERVAL_SETTING)
            .execute(db.pool())
            .await
            .expect("update setting");
        assert_eq!(default_interval_seconds(&db, true).await, DEFAULT_LIVE_INTERVAL_SECS);
    }
}
