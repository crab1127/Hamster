//! 素材采集：yt-dlp 搜索 + 下载任务（迭代 18 / D-061）。
//!
//! 分三层：
//! - `search`：跑一次 yt-dlp 解析搜索结果；
//! - `task`：`download_tasks` 表的读写；
//! - `runner`：真正跑下载进程。
//!
//! 本文件负责把它们粘起来：`CollectService` 持有**内存里的进度与进程控制**，
//! 并提供 HTTP 路由。进度不落库的实时值以内存为准（D-061 第 5 条）。

pub mod aria2_runner;
pub mod gallery;
pub mod http_runner;
pub mod live_runner;
pub mod probe;
pub mod runner;
pub mod scheduler;
pub mod screenshot_runner;
pub mod search;
pub mod task;
pub mod torrent;
pub mod watch;

use std::{
    collections::{hash_map::DefaultHasher, HashMap, HashSet},
    hash::{Hash, Hasher},
    path::{Path as FsPath, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::{
        rejection::{JsonRejection, QueryRejection},
        DefaultBodyLimit, Path, Query, State,
    },
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hdm_api_contract::{
    CaptureKind, CollectKind, CollectProvider, CollectQuality, CollectSearchItemDTO,
    CollectSearchResponseDTO, CollectStatusDTO, CollectTaskEventPayload, CreateSubscribeRequest,
    CreateTaskRequest, DirectContent, DirectSelection, DownloadStateDto, DownloadTaskDTO,
    GalleryDlSelection, LiveSelection, LiveSessionDTO, ProbeRequest, ProbeResponseDTO,
    ScreenshotSelection, SubscribeKind, SubscribeTargetDTO, TorrentSelection, YtdlpContent,
    YtdlpSelection, COLLECT_PATH, COLLECT_PROBE_PATH, COLLECT_PROBE_TORRENT_PATH,
    COLLECT_SEARCH_PATH, COLLECT_SUBSCRIPTIONS_PATH, COLLECT_SUBSCRIPTION_BY_ID_PATH,
    COLLECT_SUBSCRIPTION_RECORD_PATH, COLLECT_SUBSCRIPTION_SESSIONS_PATH, COLLECT_TASKS_PATH,
};
use hdm_resolver::{
    ResolverContext, ResolverError, ResolverFailure, ResolverRegistry, ResolverRequest,
    RESOLVER_DIRECT, RESOLVER_GALLERYDL, RESOLVER_TORRENT, RESOLVER_YTDLP,
};
use model_runtime::{ProgressLine, Provider, Quality, SearchHit, ToolId, ToolManager};
use serde::Deserialize;
use tokio::sync::{broadcast, Semaphore};

use crate::{assets::events::SseEvent, db::Db, error::ApiError, utils::now_rfc3339, AppState};

use super::{scanner, subtitle};

/// 同时下载的上限。下载是长任务且吃带宽，超过就排队。
/// 迭代 30：aria2 多任务并发默认 8（与文档一致）；yt-dlp 共用同一闸门。
pub const MAX_CONCURRENT: usize = 8;
/// 列表默认返回多少条。
const LIST_LIMIT: i64 = 200;
/// 搜索结果缓存时长。同一关键词反复搜不该反复打上游。
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(300);
/// 链接解析缓存时长：用户会反复点「解析」比较格式，5 分钟内不重打上游。
const PROBE_CACHE_TTL: Duration = Duration::from_secs(300);
/// 解析缓存最多留几条。
const PROBE_CACHE_MAX: usize = 32;
/// 种子暂存最多留几份（防止反复上传把内存撑爆）。
const TORRENT_STAGE_MAX: usize = 16;
/// 种子暂存有效期。
const TORRENT_STAGE_TTL: Duration = Duration::from_secs(torrent::TORRENT_STAGE_TTL_SECS as u64);
/// 直链 / 图集 / 种子这类没有档位的资源，统一清晰度 id。
const QUALITY_ORIGINAL: &str = "original";
/// 进度落库节流间隔（D-061 第 5 条）。
const PROGRESS_FLUSH_INTERVAL: Duration = Duration::from_secs(2);
/// SSE 进度事件节流间隔：一条进度行就推一次会把广播通道冲爆。
const PROGRESS_SSE_INTERVAL: Duration = Duration::from_secs(1);
/// 建任务路由的请求体上限：截图任务带 base64 PNG（32MB 原图约 43MB base64），
/// 其余任务都是几百字节的 JSON，放宽到 48MB 只影响这一个路由。
const TASK_BODY_LIMIT: usize = 48 * 1024 * 1024;

// ============================ 服务 ============================

/// 内存里的实时进度。DB 只是重启后的快照。
#[derive(Debug, Default)]
struct Live {
    /// 每个输出文件已下载的字节（多格式时视频、音频各一份）
    done: HashMap<String, u64>,
    /// 每个输出文件的总字节；后到的文件会让总量变大，所以进度要取高水位
    total: HashMap<String, u64>,
    /// 已展示过的最大进度，保证永不倒退
    high_water: f32,
    speed_bps: Option<u64>,
    /// 速度需要用「上一次的总已下载量 + 时间」算差分
    last_bytes: u64,
    last_at: Option<Instant>,
    /// 上次推 SSE 的时间：进度事件按任务节流，终态事件不节流。
    last_event_at: Option<Instant>,
    /// 直播已录时长（毫秒），来自 ffmpeg `out_time`。
    duration_ms: Option<i64>,
}

impl Live {
    fn bytes(&self) -> (u64, u64) {
        let done: u64 = self.done.values().sum();
        let total: u64 = self.total.values().sum();
        // 总量还没拿全时，至少不能比已下载的还小
        (done, total.max(done))
    }
}

/// 每个任务的控制位。`pause` / `cancel` 用原子标记，进程用 pid 杀。
#[derive(Debug, Default)]
pub struct TaskControl {
    pub pause: AtomicBool,
    pub cancel: AtomicBool,
    pid: Mutex<Option<u32>>,
}

impl TaskControl {
    pub fn set_pid(&self, pid: u32) {
        if let Ok(mut guard) = self.pid.lock() {
            *guard = Some(pid);
        }
    }

    pub fn clear_pid(&self) {
        if let Ok(mut guard) = self.pid.lock() {
            *guard = None;
        }
    }

    pub fn pid(&self) -> Option<u32> {
        self.pid.lock().ok().and_then(|guard| *guard)
    }
}

#[derive(Debug)]
struct CacheEntry {
    at: Instant,
    items: Vec<SearchHit>,
}

#[derive(Debug)]
struct ProbeCacheEntry {
    at: Instant,
    content: YtdlpContent,
}

/// 直链解析缓存内容。与 yt-dlp 缓存分开：直链只发一次 HEAD，命中就不该再打网络。
#[derive(Debug)]
struct DirectCacheEntry {
    at: Instant,
    content: DirectContent,
}

/// 上传种子的暂存内容（token → 字节与元信息）。建任务时消费掉。
#[derive(Debug)]
struct StagedTorrent {
    at: Instant,
    meta: torrent::TorrentMeta,
    bytes: Vec<u8>,
}

#[derive(Debug, Default)]
struct Inner {
    live: HashMap<String, Live>,
    control: HashMap<String, Arc<TaskControl>>,
    cache: HashMap<String, CacheEntry>,
    /// yt-dlp 解析结果，key 是规范化后的 URL。
    probe_cache: HashMap<String, ProbeCacheEntry>,
    /// 直链解析结果，key 是 URL + 请求头指纹（只存 hash，不存 Cookie 明文）。
    direct_probe_cache: HashMap<String, DirectCacheEntry>,
    /// 种子上传暂存，key 是 token。
    torrents: HashMap<String, StagedTorrent>,
    /// task_id → library_id：SSE 载荷要带库 id，但 `on_progress` 是同步的，
    /// 不能在那里查库。任务入队 / runner 起跑时写进来。
    task_lib: HashMap<String, String>,
    /// 自上次落库以来有变化的任务
    dirty: HashSet<String>,
}

/// 并发闸门的账本：当前上限 + 尚未偿还的欠账。
struct GateBook {
    limit: usize,
    /// 已记进 `limit`、但 semaphore 上还没真正减掉的许可数。
    ///
    /// 调低上限时若有任务正借着一批许可，`forget_permits` 只收得回「可用」的那些，
    /// 差额原先直接丢掉 → 实际并发停在旧值，下次调高时 `add_permits` 还会翻倍。
    /// 这里记账，由 `pump` 在 `try_acquire` 成功后逐个作废偿还。
    debt: usize,
}

pub struct CollectService {
    /// 全局库：download_tasks 队列。
    global: Db,
    tools: Arc<ToolManager>,
    /// 按 library_id 解析库根 / 下载目录 / 字幕目录 / 库内 Db。
    registry: Arc<crate::LibraryRegistry>,
    /// 统一解析链：默认 direct → ytdlp → gallerydl，后续新增 Resolver 只改这里。
    resolvers: Arc<ResolverRegistry>,
    sem: Arc<Semaphore>,
    /// 当前生效的并发上限与欠账。由 `collect.max_concurrent` 设置热更新，不重启服务。
    gate: Mutex<GateBook>,
    inner: Mutex<Inner>,
    /// 进程级 SSE 广播，与 `AppState.events` 同一条通道。
    events: broadcast::Sender<SseEvent>,
}

impl CollectService {
    pub fn new(
        global: Db,
        tools: Arc<ToolManager>,
        registry: Arc<crate::LibraryRegistry>,
        events: broadcast::Sender<SseEvent>,
    ) -> Arc<Self> {
        Arc::new(Self {
            global,
            tools,
            registry,
            events,
            resolvers: Arc::new(ResolverRegistry::new()),
            sem: Arc::new(Semaphore::new(MAX_CONCURRENT)),
            gate: Mutex::new(GateBook {
                limit: MAX_CONCURRENT,
                debt: 0,
            }),
            inner: Mutex::new(Inner::default()),
        })
    }

    /// 当前生效的并发上限（设置页展示与 `/status` 都读这里）。
    pub fn max_concurrent(&self) -> usize {
        self.gate.lock().expect("collect limit poisoned").limit
    }

    /// 调整并发闸门。设置 API 写入成功后调用，立即生效。
    ///
    /// 调高时空闲许可直接补上；调低时 `forget_permits` 只能收回「当前可用」的许可，
    /// 借出去的那些收不回来，差额记进 `debt`，由 [`Self::consume_debt`] 在下一轮
    /// `pump` 里「拿到就作废」逐个偿还。这样调低不会失效，调高也不会凭空翻倍。
    pub fn set_max_concurrent(&self, next: u32) {
        let next = next.clamp(1, 32) as usize;
        let mut guard = self.gate.lock().expect("collect limit poisoned");
        if guard.limit == next {
            return;
        }
        if next > guard.limit {
            let grow = next - guard.limit;
            // 先把欠账抵掉，再补真正缺的许可。
            let offset = guard.debt.min(grow);
            guard.debt -= offset;
            let add = grow - offset;
            if add > 0 {
                self.sem.add_permits(add);
            }
        } else {
            let shrink = guard.limit - next;
            let removed = self.sem.forget_permits(shrink);
            guard.debt += shrink - removed;
        }
        guard.limit = next;
    }

    /// 若有欠账则扣掉一个并返回 true（调用方负责作废刚取到的许可）。
    fn consume_debt(&self) -> bool {
        let mut guard = self.gate.lock().expect("collect limit poisoned");
        if guard.debt == 0 {
            return false;
        }
        guard.debt -= 1;
        true
    }

    /// 启动时把持久化的并发设置应用到闸门。默认 8，无需重启即可热更新。
    pub async fn apply_stored_concurrency(&self) {
        let stored: Option<String> = sqlx::query_scalar(
            "SELECT value FROM app_settings WHERE key = 'collect.max_concurrent'",
        )
        .fetch_optional(self.global.pool())
        .await
        .ok()
        .flatten();
        if let Some(value) = stored {
            if let Ok(limit) = value.parse::<u32>() {
                self.set_max_concurrent(limit);
            }
        }
    }

    pub async fn resolve_library(
        &self,
        library_id: &str,
    ) -> Result<Arc<crate::LibraryContext>, ApiError> {
        self.registry
            .resolve(library_id)
            .await
            .map_err(|error| error.into_api_error())
    }

    /// 请求体里的 library_id，缺省回落到默认库。
    pub async fn resolve_target_library_id(
        &self,
        requested: Option<&str>,
    ) -> Result<String, ApiError> {
        if let Some(id) = requested.map(str::trim).filter(|id| !id.is_empty()) {
            // 确认库存在（或可打开）
            let _ = self.resolve_library(id).await?;
            return Ok(id.to_string());
        }
        self.registry
            .default_library_id()
            .await
            .ok_or(ApiError::LibraryNotFound)
    }

    pub fn download_dir_for(&self, lib: &crate::LibraryContext) -> PathBuf {
        lib.config.downloads_dir()
    }

    /// aria2 每任务独立目录：`downloads/{task_id}/`，便于续传控制文件与取消清理。
    pub fn aria2_task_dir_for(&self, lib: &crate::LibraryContext, task_id: &str) -> PathBuf {
        self.download_dir_for(lib).join(task_id)
    }

    pub fn aria2_task_dir(&self, task_id: &str) -> PathBuf {
        self.registry
            .all()
            .into_iter()
            .next()
            .map(|lib| self.download_dir_for(&lib).join(task_id))
            .unwrap_or_else(|| PathBuf::from("downloads").join(task_id))
    }

    pub fn subtitles_dir_for(&self, lib: &crate::LibraryContext) -> PathBuf {
        lib.config.subtitles_dir()
    }

    /// 下载期间字幕先落这里：yt-dlp 用 video id 命名，拿到 `asset_id` 前定不了终名。
    ///
    /// 与缩略图的 `.tmp` 同理，失败/取消时整目录删掉即可，不会污染终态目录。
    pub fn subtitle_staging_dir_for(&self, lib: &crate::LibraryContext, task_id: &str) -> PathBuf {
        self.subtitles_dir_for(lib).join("tmp").join(task_id)
    }

    pub fn subtitle_staging_dir(&self, task_id: &str) -> PathBuf {
        self.registry
            .all()
            .into_iter()
            .next()
            .map(|lib| self.subtitles_dir_for(&lib).join("tmp").join(task_id))
            .unwrap_or_else(|| PathBuf::from("subtitles").join("tmp").join(task_id))
    }

    pub fn download_dir(&self) -> PathBuf {
        self.registry
            .all()
            .into_iter()
            .next()
            .map(|lib| self.download_dir_for(&lib))
            .unwrap_or_default()
    }

    pub fn subtitles_dir(&self) -> PathBuf {
        self.registry
            .all()
            .into_iter()
            .next()
            .map(|lib| self.subtitles_dir_for(&lib))
            .unwrap_or_default()
    }

    pub fn tools(&self) -> &Arc<ToolManager> {
        &self.tools
    }

    pub fn db(&self) -> &Db {
        &self.global
    }

    /// 启动时要做的两件事：收回残留任务 + 起进度落库循环。
    pub fn start(self: &Arc<Self>) {
        let svc = Arc::clone(self);
        tokio::spawn(async move {
            // 先杀掉本轮还挂在控制表里的子进程，再把 preparing/downloading 收回 paused。
            svc.kill_all_tracked_processes();
            if let Err(error) = task::recover_stale(&svc.global).await {
                tracing::warn!(error = %format!("{error:#}"), "恢复中断下载任务失败");
            }
            // 0003 migration 前的旧任务 url_key 为空：应用侧按稳定 URL 函数补一次。
            match task::backfill_url_keys(&svc.global).await {
                Ok(count) if count > 0 => tracing::info!(count, "回填下载任务的稳定 URL 键"),
                Ok(_) => {}
                Err(error) => tracing::warn!(error = %format!("{error:#}"), "回填稳定 URL 键失败"),
            }
            // 上次进程崩溃残留的字幕暂存目录：每个已打开库清一次
            for lib in svc.registry.all() {
                remove_dir_quiet(&lib.config.subtitles_dir().join("tmp")).await;
            }
            // 恢复出来的 paused 不进队列，等用户点继续；但队列里可能还有 queued
            svc.pump();
            // 直播暂停不能沿用过期拉流地址：未停录的中断任务重新解析后再开一段。
            svc.restart_interrupted_live_tasks().await;
            svc.pump();
            // 订阅调度：重启后从 watch_targets 的持久化状态续跑，无需额外恢复。
            svc.start_watch_scheduler();
            let mut ticker = tokio::time::interval(PROGRESS_FLUSH_INTERVAL);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticker.tick().await;
                svc.flush().await;
            }
        });
    }

    /// 杀掉控制表里登记过的下载进程树（启动回收 / 防僵尸 yt-dlp）。
    pub fn kill_all_tracked_processes(&self) {
        let pids: Vec<u32> = {
            let guard = self.inner.lock().expect("collect inner poisoned");
            guard.control.values().filter_map(|c| c.pid()).collect()
        };
        for pid in pids {
            tracing::warn!(pid, "回收卡住的下载进程");
            kill_tree(pid);
        }
        let guard = self.inner.lock().expect("collect inner poisoned");
        for control in guard.control.values() {
            control.clear_pid();
        }
    }

    // ---------------- 控制位 ----------------

    pub fn control_for(&self, task_id: &str) -> Arc<TaskControl> {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        Arc::clone(
            guard
                .control
                .entry(task_id.to_string())
                .or_insert_with(|| Arc::new(TaskControl::default())),
        )
    }

    pub fn control(&self, task_id: &str) -> Option<Arc<TaskControl>> {
        let guard = self.inner.lock().expect("collect inner poisoned");
        guard.control.get(task_id).cloned()
    }

    pub fn drop_control(&self, task_id: &str) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        guard.control.remove(task_id);
        guard.live.remove(task_id);
        guard.dirty.remove(task_id);
    }

    // ---------------- 进度 ----------------

    /// 继续下载时用 DB 里的进度给内存打底。
    ///
    /// 不seed 的话，`resume` 之后内存进度从 0 重新算，界面会先掉回 0 再爬——
    /// 明明 `.part` 里已经有 70% 了。
    pub fn seed_live(&self, task_id: &str, library_id: &str, progress: f32) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        guard
            .task_lib
            .entry(task_id.to_string())
            .or_insert_with(|| library_id.to_string());
        let live = guard.live.entry(task_id.to_string()).or_default();
        live.high_water = live.high_water.max(progress.clamp(0.0, 0.99));
    }

    /// 记住任务所属库。`create` 入队时写入，旧任务由 `seed_live` 补齐。
    fn remember_task_lib(&self, task_id: &str, library_id: &str) {
        self.inner
            .lock()
            .expect("collect inner poisoned")
            .task_lib
            .insert(task_id.to_string(), library_id.to_string());
    }

    /// 推一条任务变化事件。没有订阅者（`send` 返回 Err）时静默丢弃：
    /// SSE 是刷新提示，不能反过来拖慢下载。
    fn emit_task(&self, task_id: &str, state: DownloadStateDto, progress: f32) {
        let library_id = {
            let guard = self.inner.lock().expect("collect inner poisoned");
            guard.task_lib.get(task_id).cloned()
        };
        let Some(library_id) = library_id else {
            return;
        };
        let payload = CollectTaskEventPayload {
            task_id: task_id.to_string(),
            library_id,
            state,
            progress: progress.clamp(0.0, 1.0),
        };
        let _ = self.events.send(SseEvent::CollectTaskChanged(payload));
    }

    #[cfg(test)]
    pub(crate) fn event_sender(&self) -> broadcast::Sender<SseEvent> {
        self.events.clone()
    }

    /// 直播录制进度：字节来自 `total_size`，时长来自 `out_time`。
    pub fn on_live_progress(
        &self,
        task_id: &str,
        downloaded: Option<u64>,
        duration_ms: Option<u64>,
        file: &str,
    ) {
        if let Some(duration) = duration_ms.filter(|value| *value > 0) {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            let live = guard.live.entry(task_id.to_string()).or_default();
            let next = duration as i64;
            if live.duration_ms.is_none_or(|current| next > current) {
                live.duration_ms = Some(next);
                guard.dirty.insert(task_id.to_string());
            }
        }
        if let Some(bytes) = downloaded {
            self.on_progress(
                task_id,
                &ProgressLine {
                    status: "downloading".to_string(),
                    file: Some(file.to_string()),
                    downloaded: Some(bytes),
                    total: None,
                    total_estimate: None,
                },
            );
        }
    }

    /// 吃一行 `--progress-template` 输出。
    pub fn on_progress(&self, task_id: &str, line: &ProgressLine) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        let live = guard.live.entry(task_id.to_string()).or_default();

        if let Some(file) = &line.file {
            if let Some(downloaded) = line.downloaded {
                live.done.insert(file.clone(), downloaded);
            }
            if let Some(total) = line.effective_total() {
                // 总量只会随新格式出现而变大，取最大值防止抖动
                let slot = live.total.entry(file.clone()).or_insert(0);
                *slot = (*slot).max(total);
            }
        }

        let (done, total) = live.bytes();
        if total > 0 {
            // 封顶 0.99：一条视频常有「视频轨 + 音频轨」两个文件，视频轨下完时
            // 进度就会到 100%，但音频还在下。100% 必须只属于「真的完成了」。
            let raw = (done as f64 / total as f64).clamp(0.0, 0.99) as f32;
            if raw > live.high_water {
                live.high_water = raw;
            }
        }

        // 速度：两次进度之间的差分，第一条没有参照就是 None
        let now = Instant::now();
        if let Some(last_at) = live.last_at {
            let elapsed = now.duration_since(last_at).as_secs_f64();
            if elapsed >= 0.2 {
                let delta = done.saturating_sub(live.last_bytes);
                if delta > 0 {
                    live.speed_bps = Some((delta as f64 / elapsed) as u64);
                }
                live.last_bytes = done;
                live.last_at = Some(now);
            }
        } else {
            live.last_bytes = done;
            live.last_at = Some(now);
        }

        // SSE 按任务节流；终态事件由 set_state / fail / ingest 单独发，不在这里。
        let should_emit = live
            .last_event_at
            .map(|at| now.duration_since(at) >= PROGRESS_SSE_INTERVAL)
            .unwrap_or(true);
        let progress = live.high_water;
        if should_emit {
            live.last_event_at = Some(now);
        }
        guard.dirty.insert(task_id.to_string());
        drop(guard);
        if should_emit {
            self.emit_task(task_id, DownloadStateDto::Downloading, progress);
        }
    }

    /// 把脏任务批量落库。
    pub async fn flush(&self) {
        let (updates, durations): (Vec<(String, f64, i64, i64)>, Vec<(String, i64)>) = {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            if guard.dirty.is_empty() {
                return;
            }
            let ids: Vec<String> = guard.dirty.drain().collect();
            let mut updates = Vec::new();
            let mut durations = Vec::new();
            for id in ids {
                let Some(live) = guard.live.get(&id) else {
                    continue;
                };
                let (done, total) = live.bytes();
                updates.push((
                    id.clone(),
                    live.high_water as f64,
                    done as i64,
                    total as i64,
                ));
                if let Some(duration_ms) = live.duration_ms {
                    durations.push((id, duration_ms));
                }
            }
            (updates, durations)
        };
        if let Err(error) = task::save_progress(&self.global, updates).await {
            tracing::warn!(error = %format!("{error:#}"), "下载进度落库失败");
        }
        if let Err(error) = task::save_durations(&self.global, durations).await {
            tracing::warn!(error = %format!("{error:#}"), "直播已录时长落库失败");
        }
    }

    /// 暂停 / 取消前先把当前进度落库，避免界面回退到上次快照。
    async fn flush_one(&self, task_id: &str) {
        let (update, duration) = {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            guard.dirty.remove(task_id);
            match guard.live.get(task_id) {
                Some(live) => {
                    let (done, total) = live.bytes();
                    (
                        Some((
                            task_id.to_string(),
                            live.high_water as f64,
                            done as i64,
                            total as i64,
                        )),
                        live.duration_ms.map(|duration_ms| (task_id.to_string(), duration_ms)),
                    )
                }
                None => (None, None),
            }
        };
        if let Some(update) = update {
            let _ = task::save_progress(&self.global, vec![update]).await;
        }
        if let Some(duration) = duration {
            let _ = task::save_durations(&self.global, vec![duration]).await;
        }
    }

    // ---------------- 调度 ----------------

    /// 有空位就领任务起跑。幂等：没任务时空转一圈就退出。
    pub fn pump(self: &Arc<Self>) {
        loop {
            let Ok(permit) = Arc::clone(&self.sem).try_acquire_owned() else {
                return;
            };
            // 调低上限后遗留的欠账：拿到许可就作废，实际并发随之收敛到新值。
            if self.consume_debt() {
                permit.forget();
                continue;
            }
            let svc = Arc::clone(self);
            tokio::spawn(async move {
                match task::claim_next_queued(&svc.global).await {
                    Ok(Some(row)) => runner::run(&svc, row, permit).await,
                    Ok(None) => drop(permit),
                    Err(error) => {
                        tracing::warn!(error = %format!("{error:#}"), "领取下载任务失败");
                        drop(permit);
                    }
                }
            });
        }
    }

    // ---------------- 状态修改（runner 用） ----------------

    /// `fail` / `set_state` 低频，缺库 id 时补查一次；高频的 `on_progress` 不走这里。
    async fn ensure_task_lib(&self, task_id: &str) {
        let known = self
            .inner
            .lock()
            .expect("collect inner poisoned")
            .task_lib
            .contains_key(task_id);
        if known {
            return;
        }
        if let Ok(Some(row)) = task::get(&self.global, task_id).await {
            self.remember_task_lib(task_id, &row.library_id);
        }
    }

    fn cached_progress(&self, task_id: &str) -> f32 {
        self.inner
            .lock()
            .expect("collect inner poisoned")
            .live
            .get(task_id)
            .map(|live| live.high_water)
            .unwrap_or(0.0)
    }

    pub async fn fail(&self, task_id: &str, message: &str) {
        tracing::warn!(task_id, message, "下载任务失败");
        if let Err(error) = task::fail(&self.global, task_id, message).await {
            tracing::warn!(error = %format!("{error:#}"), "写入下载失败状态出错");
        }
        self.ensure_task_lib(task_id).await;
        self.emit_task(
            task_id,
            DownloadStateDto::Failed,
            self.cached_progress(task_id),
        );
        // 失败也清字幕暂存：半截字幕没有用，留着只会攒空目录
        remove_dir_quiet(&self.subtitle_staging_dir(task_id)).await;
        self.drop_control(task_id);
    }

    pub async fn set_state(&self, task_id: &str, state: &str) {
        if let Err(error) = task::set_state(&self.global, task_id, state, false).await {
            tracing::warn!(error = %format!("{error:#}"), "写入下载状态出错");
        }
        self.ensure_task_lib(task_id).await;
        self.emit_task(task_id, parse_state(state), self.cached_progress(task_id));
    }

    /// 下载成功后的入库。回收站/重复/超限都不算失败，只是没新增素材。
    pub async fn ingest(&self, task_id: &str, file_path: &str) {
        let row = match task::get(&self.global, task_id).await {
            Ok(Some(row)) => row,
            _ => return,
        };
        let Ok(lib) = self.resolve_library(&row.library_id).await else {
            return;
        };
        let path = PathBuf::from(file_path);
        // 归位：下载产物从 downloads/{task_id}/ 搬到独占 assets/{id}/原名，
        // 缩略图同目录。判重时归位目录自动清理。
        let settled =
            scanner::ingest_staged(&lib.db, &self.global, &row.library_id, &lib.config, &path)
                .await;

        match settled {
            Ok(settled) => {
                // 按归位后的路径找素材（不再是原下载路径）。
                // 判重时归位路径已被清理、库里没有该路径，asset_id 为 None，
                // 与原行为一致（旧代码按原下载路径同样找不到）。
                let settled_path = PathBuf::from(&settled.file_path);
                let asset_id = find_asset_id_by_path(&lib.db, &settled.file_path).await;
                if let Some(asset_id) = asset_id.as_deref() {
                    self.backfill_source(task_id, asset_id).await;
                    self.ingest_subtitles(task_id, asset_id).await;
                }
                let note = match (settled.outcome, asset_id.as_deref()) {
                    (scanner::ProcessOutcome::Inserted, Some(_))
                    | (scanner::ProcessOutcome::Updated, Some(_))
                    | (scanner::ProcessOutcome::Unchanged, Some(_)) => None,
                    (scanner::ProcessOutcome::Merged, Some(_)) => {
                        Some("内容与已有素材重复，已并入原记录".to_string())
                    }
                    (other, _) => Some(format!("已下载但未新增素材（{other:?}）")),
                };
                if let Err(error) = task::complete(
                    &self.global,
                    task_id,
                    &settled_path.to_string_lossy(),
                    asset_id.as_deref(),
                    note.as_deref(),
                )
                .await
                {
                    tracing::warn!(error = %format!("{error:#}"), "写入下载完成状态出错");
                }
                self.emit_task(task_id, DownloadStateDto::Completed, 1.0);
            }
            Err(error) => {
                let message = format!("已下载但入库失败: {error:#}");
                tracing::warn!(task_id, %message, "下载完成但入库失败");
                if let Err(error) = task::fail(&self.global, task_id, &message).await {
                    tracing::warn!(error = %format!("{error:#}"), "写入下载失败状态出错");
                }
                self.ensure_task_lib(task_id).await;
                self.emit_task(task_id, DownloadStateDto::Failed, 1.0);
            }
        }
        self.drop_control(task_id);
    }

    /// gallery-dl 多文件入库：逐个 `process_file`，任务挂第一条成功入库的素材。
    pub async fn ingest_many(&self, task_id: &str, files: &[PathBuf]) {
        let row = match task::get(&self.global, task_id).await {
            Ok(Some(row)) => row,
            _ => return,
        };
        let Ok(lib) = self.resolve_library(&row.library_id).await else {
            return;
        };
        let mut first_asset: Option<String> = None;
        let mut first_path: Option<String> = None;
        let mut ok = 0usize;
        for path in files {
            // 每个图集文件都归位到独占 assets/{id}/ 目录。
            match scanner::ingest_staged(&lib.db, &self.global, &row.library_id, &lib.config, path)
                .await
            {
                Ok(settled) => {
                    ok += 1;
                    if first_asset.is_none() {
                        // 用归位后的路径定位素材，回填来源 / 任务挂第一条。
                        if let Some(asset_id) =
                            find_asset_id_by_path(&lib.db, &settled.file_path).await
                        {
                            self.backfill_source(task_id, &asset_id).await;
                            first_asset = Some(asset_id);
                            first_path = Some(settled.file_path);
                        }
                    }
                }
                Err(error) => {
                    tracing::warn!(
                        task_id,
                        path = %path.display(),
                        error = %format!("{error:#}"),
                        "图集单文件入库失败"
                    );
                }
            }
        }

        if ok == 0 {
            self.fail(task_id, "下载文件全部入库失败").await;
            return;
        }

        let note = if files.len() > 1 {
            Some(format!("已入库 {ok}/{} 个文件", files.len()))
        } else {
            None
        };
        let path = first_path.unwrap_or_else(|| {
            files
                .first()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default()
        });
        if let Err(error) = task::complete(
            &self.global,
            task_id,
            &path,
            first_asset.as_deref(),
            note.as_deref(),
        )
        .await
        {
            tracing::warn!(error = %format!("{error:#}"), "写入图集完成状态出错");
        }
        self.emit_task(task_id, DownloadStateDto::Completed, 1.0);
        self.drop_control(task_id);
    }

    /// 把暂存的字幕搬进终态目录并入库（迭代 21 / D-066）。
    ///
    /// 「视频没有字幕」是**正常情况**：yt-dlp 只 warn 一句，`--no-warnings` 下完全静默，
    /// 视频照常入库。这里不因为找不到字幕而判任务失败。
    pub async fn ingest_subtitles(&self, task_id: &str, asset_id: &str) {
        let staging = self.subtitle_staging_dir(task_id);
        let candidates = subtitle::list_subtitle_files(&staging);
        if candidates.is_empty() {
            remove_dir_quiet(&staging).await;
            return;
        }

        let Some((lang, file)) = subtitle::pick_preferred(candidates) else {
            // 文件名里连语言段都没有，不是 yt-dlp 的产物形态：清掉暂存目录收工
            remove_dir_quiet(&staging).await;
            return;
        };

        let row = match task::get(&self.global, task_id).await {
            Ok(Some(row)) => row,
            _ => {
                remove_dir_quiet(&staging).await;
                return;
            }
        };
        let Ok(lib) = self.resolve_library(&row.library_id).await else {
            remove_dir_quiet(&staging).await;
            return;
        };
        match subtitle::ingest_file(
            &lib.db,
            &self.global,
            &row.library_id,
            &lib.config.subtitles_dir(),
            asset_id,
            &lang,
            subtitle::SOURCE_DOWNLOADED,
            &file,
        )
        .await
        {
            Ok(count) => tracing::info!(%asset_id, %lang, count, "字幕入库完成"),
            Err(error) => {
                tracing::warn!(%asset_id, %lang, error = %format!("{error:#}"), "字幕入库失败")
            }
        }
        remove_dir_quiet(&staging).await;
    }

    /// 把下载任务的来源回填到素材（迭代 19 / D-062）。
    ///
    /// 只在字段为空时写（`COALESCE(原值, 新值)`）：用户手改过的平台名与来源不能被覆盖。
    /// 直链任务没有识别出 provider 时只写 `source_url`，平台名保持 NULL。
    async fn backfill_source(&self, task_id: &str, asset_id: &str) {
        let row = match task::get(&self.global, task_id).await {
            Ok(Some(row)) => row,
            Ok(None) => return,
            Err(error) => {
                tracing::warn!(task_id, error = %format!("{error:#}"), "读取下载任务失败");
                return;
            }
        };

        let url = (!row.url.trim().is_empty()).then(|| row.url.clone());
        let platform = CollectProvider::label_of(row.provider.as_deref());
        if url.is_none() && platform.is_none() {
            return;
        }

        let asset_id = asset_id.to_string();
        let now = now_rfc3339();
        let Ok(lib) = self.resolve_library(&row.library_id).await else {
            return;
        };
        if let Err(error) = lib
            .db
            .write(move |pool| async move {
                sqlx::query(
                    "UPDATE assets
                        SET source_url = COALESCE(source_url, ?),
                            platform_source = COALESCE(platform_source, ?),
                            updated_at = ?
                      WHERE id = ? AND deleted_at IS NULL",
                )
                .bind(url)
                .bind(platform)
                .bind(&now)
                .bind(&asset_id)
                .execute(&pool)
                .await?;
                Ok(())
            })
            .await
        {
            tracing::warn!(error = %format!("{error:#}"), "回填素材来源失败");
        }
    }

    /// 取消时清掉半成品：`.part` 与已经落地但没合并的分片。
    /// 内存里有文件名就用内存的；服务重启过（内存空了）就按 `video_id` 前缀兜底。
    pub async fn cleanup_partials(&self, row: &task::TaskRow) {
        if row.engine == task::ENGINE_ARIA2
            || row.engine == task::ENGINE_HTTP
            || row.engine == task::ENGINE_GALLERYDL
            || row.engine == task::ENGINE_SCREENSHOT
            || row.engine == task::ENGINE_FFMPEG
        {
            // 已入库的文件路径就在任务目录里，删目录等于删素材；只有未入库时才清。
            if row.asset_id.is_none() && row.state != task::STATE_COMPLETED {
                remove_dir_quiet(&self.aria2_task_dir(&row.id)).await;
            }
            return;
        }

        let mut names: Vec<String> = {
            let guard = self.inner.lock().expect("collect inner poisoned");
            guard
                .live
                .get(&row.id)
                .map(|live| live.done.keys().cloned().collect())
                .unwrap_or_default()
        };

        if names.is_empty() {
            if let Some(video_id) = &row.video_id {
                names = scan_by_prefix(&self.download_dir(), video_id).await;
            }
        }

        for name in names {
            let path = if FsPath::new(&name).is_absolute() {
                PathBuf::from(&name)
            } else {
                self.download_dir().join(&name)
            };
            remove_file_quiet(&path).await;
            remove_file_quiet(&PathBuf::from(format!("{}.part", path.display()))).await;
        }

        // 字幕暂存目录一并清掉：取消/暂停后重跑会重新拉，留着只会积垃圾
        remove_dir_quiet(&self.subtitle_staging_dir(&row.id)).await;
    }

    // ---------------- 查询 ----------------

    pub async fn status(&self) -> CollectStatusDTO {
        let download_dir = match self.registry.default_library().await {
            Some(lib) => lib.config.downloads_dir().display().to_string(),
            None => String::new(),
        };
        let ytdlp = self.tools.resolve(ToolId::YtDlp);
        let version = match &ytdlp {
            Some(tool) => {
                model_runtime::probe_version(&tool.path, ToolId::YtDlp.version_arg()).await
            }
            None => None,
        };
        let aria2 = self.tools.resolve(ToolId::Aria2);
        let aria2_version = match &aria2 {
            Some(tool) => {
                model_runtime::probe_version(&tool.path, ToolId::Aria2.version_arg()).await
            }
            None => None,
        };
        let gallerydl = self.tools.resolve(ToolId::GalleryDl);
        let gallerydl_version = match &gallerydl {
            Some(tool) => {
                model_runtime::probe_version(&tool.path, ToolId::GalleryDl.version_arg()).await
            }
            None => None,
        };
        let ffmpeg_ready = self.tools.executable(ToolId::Ffmpeg).is_some();
        let ready = ytdlp.is_some();
        let aria2_ready = aria2.is_some();

        CollectStatusDTO {
            ready,
            ytdlp_version: version,
            aria2_ready,
            aria2_version,
            gallerydl_ready: gallerydl.is_some(),
            gallerydl_version,
            ffmpeg_ready,
            download_dir,
            providers: CollectProvider::ALL
                .iter()
                .map(|provider| provider.as_str().to_string())
                .collect(),
            max_concurrent: self.max_concurrent() as u32,
            note: if ready {
                None
            } else {
                Some("还缺 yt-dlp：去 设置 → 外部工具 点「下载」。".to_string())
            },
        }
    }

    pub async fn search(
        &self,
        provider: CollectProvider,
        keyword: &str,
        limit: u32,
    ) -> Result<CollectSearchResponseDTO, ApiError> {
        let engine = to_engine(provider);
        let limit = model_runtime::clamp_limit(Some(limit));
        let key = format!("{}|{}|{}", engine.as_str(), keyword, limit);

        {
            let guard = self.inner.lock().expect("collect inner poisoned");
            if let Some(entry) = guard.cache.get(&key) {
                if entry.at.elapsed() < SEARCH_CACHE_TTL {
                    return Ok(CollectSearchResponseDTO {
                        provider: provider.as_str().to_string(),
                        keyword: keyword.to_string(),
                        items: entry
                            .items
                            .iter()
                            .map(|hit| map_hit(hit, provider))
                            .collect(),
                        cached: true,
                        elapsed_ms: 0,
                    });
                }
            }
        }

        let ytdlp = self
            .tools
            .executable(ToolId::YtDlp)
            .ok_or_else(|| ApiError::ToolNotReady {
                tool: "yt-dlp".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            })?;

        let started = Instant::now();
        let items = search::run(&ytdlp, engine, keyword, limit)
            .await
            .map_err(ApiError::UpstreamUnavailable)?;
        let elapsed_ms = started.elapsed().as_millis() as u64;

        {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            // 缓存别无限长：顺手清掉过期的
            guard
                .cache
                .retain(|_, entry| entry.at.elapsed() < SEARCH_CACHE_TTL);
            guard.cache.insert(
                key,
                CacheEntry {
                    at: Instant::now(),
                    items: items.clone(),
                },
            );
        }

        Ok(CollectSearchResponseDTO {
            provider: provider.as_str().to_string(),
            keyword: keyword.to_string(),
            items: items.iter().map(|hit| map_hit(hit, provider)).collect(),
            cached: false,
            elapsed_ms,
        })
    }

    /// 链接解析：**只读**，不产生任何下载副作用。
    ///
    /// 具体判型与解析顺序由 [`ResolverRegistry`] 决定（默认 direct → ytdlp → gallerydl）；
    /// 这里只负责安全校验、HEAD 探测、缓存和把结果/错误翻译回现有契约。
    pub async fn probe(&self, request: ProbeRequest) -> Result<ProbeResponseDTO, ApiError> {
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ApiError::InvalidRequest("缺少链接 url".to_string()));
        }
        if download::looks_like_magnet(raw) {
            return Err(ApiError::InvalidRequest(
                "磁力链接解析暂未支持（预留能力）".to_string(),
            ));
        }
        // probe 会让 yt-dlp 访问用户手输的任意地址，风险与 import 同级，走同一套私网拒绝。
        let target = crate::assets::import::ensure_public_url(raw).await?;
        let url = target.to_string();

        if download::looks_like_stream(&url) {
            return Err(ApiError::InvalidRequest(
                "这是流媒体分片地址，请粘贴对应的页面链接再解析".to_string(),
            ));
        }

        // 直链结果缓存：同一链接反复点解析不该反复发 HEAD。
        // key 带请求头指纹，换 Referer / Cookie 视为不同结果。
        let direct_key = direct_cache_key(&url, &request);
        if let Some(hit) = self.cached_direct(&direct_key) {
            return Ok(ProbeResponseDTO::Direct(hit));
        }
        let started = Instant::now();

        // 响应头优先：Content-Type 决定类型与后缀；拿不到可用类型再看 URL 后缀。
        // 结果原样交给直链 Resolver，server 不再自己判型。
        let headers = probe_headers(&request);
        let remote = aria2_runner::probe_remote(&url, &headers).await;
        let remote_for_resolver = remote.as_ref().map(|probe| hdm_resolver::RemoteProbe {
            status: probe.status,
            content_type: probe.content_type.clone(),
            content_length: probe.content_length,
        });

        // yt-dlp 解析缓存：只对「页面型」链接生效，直链已由上面的缓存提前返回。
        if self.tools.executable(ToolId::YtDlp).is_some()
            && !looks_like_direct_response(&url, remote.as_ref())
            && !is_live_page_url(&url)
        {
            if let Some(hit) = self.cached_probe(&url) {
                return Ok(ProbeResponseDTO::Ytdlp(hit));
            }
        }

        let ctx = ResolverContext {
            ytdlp: self.tools.executable(ToolId::YtDlp),
            gallerydl: self.tools.executable(ToolId::GalleryDl),
            ..Default::default()
        };
        let resolver_request = ResolverRequest {
            url: url.clone(),
            headers,
            remote: remote_for_resolver,
        };

        let result = self
            .resolvers
            .probe_detailed(&ctx, &resolver_request, None)
            .await
            .map_err(|failures| resolver_failures_to_api(failures, remote.as_ref()))?;
        let elapsed_ms = started.elapsed().as_millis() as u64;

        match result.payload {
            hdm_resolver::ResolverPayload::Direct(mut content) => {
                content.elapsed_ms = elapsed_ms;
                self.store_direct(direct_key, content.clone());
                Ok(ProbeResponseDTO::Direct(content))
            }
            hdm_resolver::ResolverPayload::Ytdlp(mut content) => {
                content.elapsed_ms = elapsed_ms;
                if !content.is_live {
                    self.store_probe(url, content.clone());
                }
                Ok(ProbeResponseDTO::Ytdlp(content))
            }
            hdm_resolver::ResolverPayload::Gallery(content) => {
                Ok(ProbeResponseDTO::GalleryDl(content))
            }
        }
    }

    /// 种子上传解析：解析文件列表并暂存字节，返回 `{ kind: "torrent", content }`。
    ///
    /// 只读语义之外唯一做的事是暂存（30 分钟过期），不创建任务。
    pub fn probe_torrent(&self, bytes: Vec<u8>) -> Result<ProbeResponseDTO, ApiError> {
        let meta = torrent::parse(&bytes).map_err(ApiError::InvalidRequest)?;
        let token = uuid::Uuid::now_v7().to_string();
        let expires_at = rfc3339_after(TORRENT_STAGE_TTL);
        {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            guard
                .torrents
                .retain(|_, staged| staged.at.elapsed() < TORRENT_STAGE_TTL);
            if guard.torrents.len() >= TORRENT_STAGE_MAX {
                guard.torrents.clear();
            }
            guard.torrents.insert(
                token.clone(),
                StagedTorrent {
                    at: Instant::now(),
                    meta: meta.clone(),
                    bytes,
                },
            );
        }
        Ok(ProbeResponseDTO::Torrent(torrent::to_content(
            &meta, token, expires_at,
        )))
    }

    fn cached_probe(&self, url: &str) -> Option<YtdlpContent> {
        let guard = self.inner.lock().ok()?;
        let entry = guard.probe_cache.get(url)?;
        if entry.at.elapsed() >= PROBE_CACHE_TTL {
            return None;
        }
        Some(YtdlpContent {
            cached: true,
            elapsed_ms: 0,
            ..entry.content.clone()
        })
    }

    fn store_probe(&self, url: String, content: YtdlpContent) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        // 顺手清过期的；满了就整表清空（解析结果只用于「刚点过的那几个链接」）。
        guard
            .probe_cache
            .retain(|_, entry| entry.at.elapsed() < PROBE_CACHE_TTL);
        if guard.probe_cache.len() >= PROBE_CACHE_MAX {
            guard.probe_cache.clear();
        }
        guard.probe_cache.insert(
            url,
            ProbeCacheEntry {
                at: Instant::now(),
                content,
            },
        );
    }

    /// 直链缓存 key：请求头参与指纹，带不同 Referer 的同一 URL 不共用结果。
    /// Cookie 只参与 hash，不把明文写进 key。
    fn cached_direct(&self, key: &str) -> Option<DirectContent> {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        let entry = guard.direct_probe_cache.get(key)?;
        if entry.at.elapsed() >= PROBE_CACHE_TTL {
            guard.direct_probe_cache.remove(key);
            return None;
        }
        let mut content = entry.content.clone();
        content.cached = true;
        content.elapsed_ms = 0;
        Some(content)
    }

    fn store_direct(&self, key: String, content: DirectContent) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        guard
            .direct_probe_cache
            .retain(|_, entry| entry.at.elapsed() < PROBE_CACHE_TTL);
        if guard.direct_probe_cache.len() >= PROBE_CACHE_MAX {
            if let Some(oldest) = guard
                .direct_probe_cache
                .iter()
                .min_by_key(|(_, entry)| entry.at)
                .map(|(key, _)| key.clone())
            {
                guard.direct_probe_cache.remove(&oldest);
            }
        }
        guard.direct_probe_cache.insert(
            key,
            DirectCacheEntry {
                at: Instant::now(),
                content,
            },
        );
    }

    /// 创建下载任务：唯一的写入口。入队后由路由层立刻 `pump()` 开始下载。
    pub async fn create(&self, request: CreateTaskRequest) -> Result<DownloadTaskDTO, ApiError> {
        let options = request.options().clone();
        let library_id = self
            .resolve_target_library_id(options.library_id.as_deref())
            .await?;
        let file_name = normalize_file_name(options.file_name.as_deref());
        let file_type = normalize_file_type(options.file_type.as_deref());
        let extension = normalize_extension(options.extension.as_deref())?;

        let result = match request {
            CreateTaskRequest::Direct(selection) => {
                self.create_direct(&library_id, selection, file_name, file_type, extension)
                    .await
            }
            CreateTaskRequest::Ytdlp(selection) => {
                self.create_ytdlp(&library_id, selection, file_name, file_type, extension)
                    .await
            }
            CreateTaskRequest::GalleryDl(selection) => {
                self.create_gallery(&library_id, selection, file_name, file_type, extension)
                    .await
            }
            CreateTaskRequest::Torrent(selection) => {
                self.create_torrent(&library_id, selection, file_name, file_type, extension)
                    .await
            }
            CreateTaskRequest::Screenshot(selection) => {
                self.create_screenshot_task(&library_id, selection, file_name, file_type, extension)
                    .await
            }
            CreateTaskRequest::Live(selection) => {
                self.create_live(&library_id, selection, file_name, file_type, extension)
                    .await
            }
        };
        if let Ok(dto) = &result {
            self.remember_task_lib(&dto.id, &dto.library_id);
            self.emit_task(&dto.id, dto.state, dto.progress);
        }
        result
    }

    async fn create_direct(
        &self,
        library_id: &str,
        selection: DirectSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<DownloadTaskDTO, ApiError> {
        let url = model_runtime::validate_url(&selection.url).map_err(ApiError::InvalidRequest)?;
        let target = crate::assets::import::ensure_public_url(&url).await?;
        let url = canonicalize_collect_url(target.as_str());

        let url_key = download::stable_url_key(&url);
        if let Some(existing) = task::find_active_by_key(&self.global, library_id, &url_key)
            .await
            .map_err(ApiError::Internal)?
        {
            tracing::info!(task_id = %existing.id, %url_key, "复用进行中的同 URL 下载任务");
            return Ok(self.to_dto(existing));
        }

        let referer = non_empty(selection.options.referer.clone());
        let user_agent = non_empty(selection.options.user_agent.clone());
        let cookie = non_empty(selection.options.cookie.clone());
        let mut headers: Vec<(String, String)> = Vec::new();
        if let Some(value) = referer.as_deref() {
            headers.push(("Referer".to_string(), value.to_string()));
        }
        if let Some(value) = cookie.as_deref() {
            headers.push(("Cookie".to_string(), value.to_string()));
        }
        if let Some(value) = user_agent.as_deref() {
            headers.push(("User-Agent".to_string(), value.to_string()));
        }
        let remote = aria2_runner::probe_remote(&url, &headers).await;
        let content_type = remote
            .as_ref()
            .and_then(|probe| probe.content_type.as_deref());
        let content_length = remote.as_ref().and_then(|probe| probe.content_length);
        // 用户没填后缀时优先用响应 Content-Type 推出的后缀，其次才用 URL 后缀
        let extension = extension.or_else(|| download::extension_from_content_type(content_type));
        let aria2_ready = self.tools.executable(ToolId::Aria2).is_some();
        let cfg = download::DownloadConfig::default();
        let engine: &'static str = match download::choose_engine(
            download::SourceKind::DirectFile,
            content_length,
            aria2_ready,
            &cfg,
        ) {
            Ok(download::Engine::Http) => task::ENGINE_HTTP,
            Ok(
                download::Engine::Aria2
                | download::Engine::Aria2Torrent
                | download::Engine::Aria2Magnet,
            ) => task::ENGINE_ARIA2,
            Ok(download::Engine::YtDlp) => task::ENGINE_YTDLP,
            Ok(download::Engine::GalleryDl) => task::ENGINE_GALLERYDL,
            Err(error) => return Err(ApiError::InvalidRequest(error.to_string())),
        };

        let title = file_name.clone().or_else(|| download::url_basename(&url));
        let id = uuid::Uuid::now_v7().to_string();
        let row = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                kind: CollectKind::Direct.as_str().to_string(),
                source: "url".to_string(),
                provider: infer_provider(&url).map(|value| value.as_str().to_string()),
                video_id: None,
                url,
                url_key,
                referer,
                user_agent,
                cookie,
                title,
                uploader: None,
                duration_ms: None,
                thumbnail_url: None,
                quality: CollectQuality::Best.as_str().to_string(),
                format_id: None,
                resolver_id: RESOLVER_DIRECT.to_string(),
                quality_id: Some(QUALITY_ORIGINAL.to_string()),
                resolver_options_json: None,
                engine: engine.to_string(),
                file_name,
                file_type,
                extension,
                source_path: None,
                select_files: None,
                shot_kind: None,
                stream_url: None,
                stream_protocol: None,
            },
        )
        .await
        .map_err(ApiError::Internal)?;
        Ok(self.to_dto(row))
    }

    async fn create_ytdlp(
        &self,
        library_id: &str,
        selection: YtdlpSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<DownloadTaskDTO, ApiError> {
        let raw = model_runtime::validate_url(&selection.url).map_err(ApiError::InvalidRequest)?;
        let url = canonicalize_collect_url(&raw);
        let quality = CollectQuality::parse_loose(selection.quality.as_deref());

        let url_key = download::stable_url_key(&url);
        if let Some(existing) = task::find_active_by_key(&self.global, library_id, &url_key)
            .await
            .map_err(ApiError::Internal)?
        {
            tracing::info!(task_id = %existing.id, %url_key, "复用进行中的同 URL 下载任务");
            return Ok(self.to_dto(existing));
        }

        // 旧客户端或整页采集仍可能用 ytdlp 提交直播间。这里补一次解析，改走 ffmpeg 录制。
        if selection.is_live || is_live_page_url(&url) {
            if let Some(dto) = self
                .try_create_live_from_ytdlp(
                    library_id,
                    &url,
                    &selection,
                    file_name.clone(),
                    file_type.clone(),
                    extension.clone(),
                )
                .await?
            {
                return Ok(dto);
            }
        }

        // probe 给的选择器（可能形如 `137+ba`）。它会被拼进 `yt-dlp -f`，必须先洗。
        let format_id = selection
            .format_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(model_runtime::validate_format_id)
            .transpose()
            .map_err(ApiError::InvalidRequest)?;

        // 工具不在就当场拒，别让用户等一个必然失败的任务
        if self.tools.executable(ToolId::YtDlp).is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "yt-dlp".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            });
        }
        if quality.needs_ffmpeg() && self.tools.ffmpeg_dir().is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "ffmpeg".to_string(),
                hint: "仅音频需要 ffmpeg，去 设置 → 外部工具 安装".to_string(),
            });
        }

        let provider = non_empty(selection.provider)
            .or_else(|| infer_provider(&url).map(|value| value.as_str().to_string()));
        let title = non_empty(selection.title).or_else(|| file_name.clone());
        let id = uuid::Uuid::now_v7().to_string();
        let row = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                kind: CollectKind::Ytdlp.as_str().to_string(),
                source: "url".to_string(),
                provider,
                video_id: None,
                url,
                url_key,
                referer: non_empty(selection.options.referer),
                user_agent: non_empty(selection.options.user_agent),
                cookie: non_empty(selection.options.cookie),
                title,
                uploader: non_empty(selection.uploader),
                duration_ms: selection.duration_ms,
                thumbnail_url: non_empty(selection.thumbnail_url),
                quality: quality.as_str().to_string(),
                format_id: format_id.clone(),
                // 统一清晰度先与旧选择器对齐，runner 仍读 format_id。
                resolver_id: RESOLVER_YTDLP.to_string(),
                quality_id: format_id.clone(),
                resolver_options_json: None,
                engine: task::ENGINE_YTDLP.to_string(),
                file_name,
                file_type,
                extension,
                source_path: None,
                select_files: None,
                shot_kind: None,
                stream_url: None,
                stream_protocol: None,
            },
        )
        .await
        .map_err(ApiError::Internal)?;
        let dto = self.to_dto(row);
        if selection.is_live {
            self.bind_live_task(&dto, format_id.as_deref()).await;
        }
        Ok(dto)
    }

    async fn create_live(
        &self,
        library_id: &str,
        selection: LiveSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<DownloadTaskDTO, ApiError> {
        let page = model_runtime::validate_url(&selection.url).map_err(ApiError::InvalidRequest)?;
        let page = canonicalize_collect_url(&page);
        let page_target = crate::assets::import::ensure_public_url(&page).await?;
        let page = canonicalize_collect_url(page_target.as_str());

        let stream_url =
            model_runtime::validate_url(&selection.stream_url).map_err(ApiError::InvalidRequest)?;
        crate::assets::import::ensure_public_url(&stream_url).await?;

        if self.tools.executable(ToolId::Ffmpeg).is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "ffmpeg".to_string(),
                hint: "直播录制需要 ffmpeg，去 设置 → 外部工具 安装".to_string(),
            });
        }

        let url_key = download::stable_url_key(&page);
        if let Some(existing) = task::find_active_by_key(&self.global, library_id, &url_key)
            .await
            .map_err(ApiError::Internal)?
        {
            tracing::info!(task_id = %existing.id, %url_key, "复用进行中的同直播间录制任务");
            return Ok(self.to_dto(existing));
        }

        let format_id = selection
            .format_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.split('+').next().unwrap_or(value))
            .map(model_runtime::validate_format_id)
            .transpose()
            .map_err(ApiError::InvalidRequest)?;

        let protocol = non_empty(selection.protocol.clone()).unwrap_or_else(|| {
            if selection.ext.as_deref().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("fmp4") || ext.eq_ignore_ascii_case("m3u8")
            }) {
                "m3u8".to_string()
            } else {
                "https".to_string()
            }
        });
        let ext = extension.or_else(|| non_empty(selection.ext.clone()));
        let referer = non_empty(selection.options.referer.clone()).or_else(|| Some(page.clone()));
        let provider = non_empty(selection.provider)
            .or_else(|| infer_provider(&page).map(|value| value.as_str().to_string()));
        let title = non_empty(selection.title).or_else(|| file_name.clone());
        let id = uuid::Uuid::now_v7().to_string();
        let row = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                kind: CollectKind::Live.as_str().to_string(),
                source: "url".to_string(),
                provider,
                video_id: None,
                url: page,
                url_key,
                referer,
                user_agent: non_empty(selection.options.user_agent),
                cookie: non_empty(selection.options.cookie),
                title,
                uploader: non_empty(selection.uploader),
                duration_ms: None,
                thumbnail_url: non_empty(selection.thumbnail_url),
                quality: CollectQuality::Best.as_str().to_string(),
                format_id: format_id.clone(),
                resolver_id: RESOLVER_YTDLP.to_string(),
                quality_id: format_id.clone(),
                resolver_options_json: None,
                engine: task::ENGINE_FFMPEG.to_string(),
                file_name,
                file_type: file_type.or_else(|| Some("video".to_string())),
                extension: ext,
                source_path: None,
                select_files: None,
                shot_kind: None,
                stream_url: Some(stream_url),
                stream_protocol: Some(protocol),
            },
        )
        .await
        .map_err(ApiError::Internal)?;
        let dto = self.to_dto(row);
        self.bind_live_task(&dto, format_id.as_deref()).await;
        Ok(dto)
    }

    /// 旧的 ytdlp 建任务若其实是直播，解析一次并改建成 live 任务。
    /// 确认不是直播时返回 `None`，由调用方继续走点播下载。
    async fn try_create_live_from_ytdlp(
        &self,
        library_id: &str,
        url: &str,
        selection: &YtdlpSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<Option<DownloadTaskDTO>, ApiError> {
        let ytdlp = self
            .tools
            .executable(ToolId::YtDlp)
            .ok_or_else(|| ApiError::ToolNotReady {
                tool: "yt-dlp".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            })?;
        let headers = probe_headers(&ProbeRequest {
            url: url.to_string(),
            referer: selection.options.referer.clone(),
            cookie: selection.options.cookie.clone(),
            user_agent: selection.options.user_agent.clone(),
        });
        let info = probe::run(&ytdlp, url, &headers)
            .await
            .map_err(ApiError::InvalidRequest)?;
        if !info.is_live {
            return Ok(None);
        }
        let format = download::pick_format(&info.formats, selection.format_id.as_deref())
            .ok_or_else(|| {
                ApiError::InvalidRequest(
                    "直播间没有可录制的拉流地址，请重新解析后再录制".to_string(),
                )
            })?;
        let stream_url = format
            .url
            .clone()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| {
                ApiError::InvalidRequest(
                    "直播间没有可录制的拉流地址，请重新解析后再录制".to_string(),
                )
            })?;
        let referer = format
            .http_headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("referer"))
            .map(|(_, value)| value.clone())
            .or_else(|| non_empty(selection.options.referer.clone()))
            .or_else(|| Some(url.to_string()));
        let user_agent = format
            .http_headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("user-agent"))
            .map(|(_, value)| value.clone())
            .or_else(|| non_empty(selection.options.user_agent.clone()));
        let live = LiveSelection {
            url: url.to_string(),
            stream_url,
            protocol: format.protocol.clone(),
            ext: format.ext.clone(),
            format_id: Some(format.format_id.clone()),
            format_note: format.format_note.clone(),
            title: non_empty(selection.title.clone())
                .or_else(|| Some(info.title.clone()).filter(|title| !title.trim().is_empty())),
            uploader: non_empty(selection.uploader.clone()).or(info.uploader.clone()),
            thumbnail_url: non_empty(selection.thumbnail_url.clone())
                .or(info.thumbnail_url.clone()),
            provider: selection.provider.clone(),
            options: hdm_api_contract::TaskOptions {
                library_id: Some(library_id.to_string()),
                file_name: file_name.clone(),
                file_type: file_type.clone(),
                extension: extension.clone().or(format.ext.clone()),
                referer,
                user_agent,
                cookie: selection.options.cookie.clone(),
            },
        };
        let dto = self
            .create_live(library_id, live, file_name, file_type, extension)
            .await?;
        Ok(Some(dto))
    }

    /// 直播任务建好后：确保直播间监听存在，并把任务绑定到当前活跃场次。
    ///
    /// 解析链接不再直接写 `watch_targets`；用户为直播创建任务（手动开始录制）时才自动登记。
    /// 失败只记日志，不影响任务本身继续下载。
    async fn bind_live_task(&self, task: &DownloadTaskDTO, format_id: Option<&str>) {
        let url_key = download::stable_url_key(&task.url);
        let target = match watch::find_target_by_key(&self.global, watch::KIND_LIVE, &url_key).await
        {
            Ok(Some(existing)) => existing,
            Ok(None) => {
                let interval_seconds =
                    scheduler::default_interval_seconds(&self.global, true).await;
                let inserted = watch::insert_target(
                    &self.global,
                    watch::NewWatchTarget {
                        kind: watch::KIND_LIVE.to_string(),
                        resolver_id: RESOLVER_YTDLP.to_string(),
                        source_url: task.url.clone(),
                        url_key: url_key.clone(),
                        canonical_id: String::new(),
                        title: task.title.clone(),
                        library_id: task.library_id.clone(),
                        quality_id: None,
                        format_id: format_id.map(str::to_string),
                        headers_json: None,
                        interval_seconds,
                        // 自动登记的直播间没有用户配置的优先级，默认普通。
                        priority: 0,
                    },
                )
                .await;
                match inserted {
                    Ok(row) => row,
                    Err(error) => {
                        // 并发建任务撞唯一键时回查已有订阅。
                        match watch::find_target_by_key(&self.global, watch::KIND_LIVE, &url_key)
                            .await
                        {
                            Ok(Some(existing)) => existing,
                            _ => {
                                tracing::warn!(task_id = %task.id, error = %format!("{error:#}"), "直播任务自动登记直播间失败");
                                return;
                            }
                        }
                    }
                }
            }
            Err(error) => {
                tracing::warn!(task_id = %task.id, error = %format!("{error:#}"), "查询直播间订阅失败");
                return;
            }
        };

        let session = match watch::start_live_session(
            &self.global,
            &target.id,
            task.title.as_deref(),
        )
        .await
        {
            Ok((session, _inserted)) => session,
            Err(error) => {
                tracing::warn!(task_id = %task.id, error = %format!("{error:#}"), "直播任务绑定场次失败");
                return;
            }
        };
        // 已有任务仍在进行时不覆盖。上一场任务已经结束时，改绑到这次新建的任务。
        let bound_open = match session.task_id.as_deref() {
            Some(task_id) if task_id != task.id => task::get(&self.global, task_id)
                .await
                .ok()
                .flatten()
                .is_some_and(|row| watch::live_task_is_open(&row.state)),
            _ => false,
        };
        if !bound_open {
            let _ = watch::attach_session_task(&self.global, &session.id, &task.id).await;
        }
        let _ = watch::link_task(&self.global, &task.id, &target.id, &session.session_key).await;
    }

    /// 用户停止或取消直播任务时，记下本场停录，避免仍开播时被调度器立刻拉起。
    async fn mark_live_user_stopped(&self, row: &task::TaskRow) {
        if row.kind != CollectKind::Live.as_str() {
            return;
        }
        let session = match watch::get_active_session_by_task(&self.global, &row.id).await {
            Ok(session) => session,
            Err(error) => {
                tracing::warn!(task_id = %row.id, error = %format!("{error:#}"), "查找直播场次失败");
                return;
            }
        };
        if let Some(session) = session {
            let _ = watch::set_session_user_stopped(&self.global, &session.watch_target_id, true)
                .await;
        }
    }

    async fn create_gallery(
        &self,
        library_id: &str,
        selection: GalleryDlSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<DownloadTaskDTO, ApiError> {
        let raw = model_runtime::validate_url(&selection.url).map_err(ApiError::InvalidRequest)?;
        let url = canonicalize_collect_url(&raw);

        let url_key = download::stable_url_key(&url);
        if let Some(existing) = task::find_active_by_key(&self.global, library_id, &url_key)
            .await
            .map_err(ApiError::Internal)?
        {
            tracing::info!(task_id = %existing.id, %url_key, "复用进行中的同 URL 下载任务");
            return Ok(self.to_dto(existing));
        }
        if self.tools.executable(ToolId::GalleryDl).is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "gallery-dl".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            });
        }

        let title = non_empty(selection.title)
            .or_else(|| file_name.clone())
            .or_else(|| download::url_basename(&url));
        let id = uuid::Uuid::now_v7().to_string();
        let row = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                kind: CollectKind::GalleryDl.as_str().to_string(),
                source: "url".to_string(),
                provider: infer_provider(&url).map(|value| value.as_str().to_string()),
                video_id: None,
                url,
                url_key,
                referer: non_empty(selection.options.referer),
                user_agent: non_empty(selection.options.user_agent),
                cookie: non_empty(selection.options.cookie),
                title,
                uploader: None,
                duration_ms: None,
                thumbnail_url: None,
                quality: CollectQuality::Best.as_str().to_string(),
                // 图集整集：没有条目总数时用 count:0，进度按已落盘文件数估算
                format_id: Some("count:0".to_string()),
                resolver_id: RESOLVER_GALLERYDL.to_string(),
                quality_id: Some(QUALITY_ORIGINAL.to_string()),
                resolver_options_json: None,
                engine: task::ENGINE_GALLERYDL.to_string(),
                file_name,
                file_type,
                extension,
                source_path: None,
                select_files: None,
                shot_kind: None,
                stream_url: None,
                stream_protocol: None,
            },
        )
        .await
        .map_err(ApiError::Internal)?;
        Ok(self.to_dto(row))
    }

    async fn create_torrent(
        &self,
        library_id: &str,
        selection: TorrentSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<DownloadTaskDTO, ApiError> {
        let staged = {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            guard.torrents.remove(&selection.token)
        };
        let Some(staged) = staged else {
            return Err(ApiError::InvalidRequest(
                "种子已过期或不存在，请重新上传".to_string(),
            ));
        };
        if staged.at.elapsed() >= TORRENT_STAGE_TTL {
            return Err(ApiError::InvalidRequest(
                "种子已过期，请重新上传".to_string(),
            ));
        }
        if self.tools.executable(ToolId::Aria2).is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "aria2-next".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            });
        }
        let selected = torrent::normalize_selection(&staged.meta, selection.files.as_deref())
            .map_err(ApiError::InvalidRequest)?;
        let lib = self.resolve_library(library_id).await?;

        let id = uuid::Uuid::now_v7().to_string();
        let task_dir = self.aria2_task_dir_for(&lib, &id);
        if let Err(error) = tokio::fs::create_dir_all(&task_dir).await {
            return Err(ApiError::Internal(anyhow::anyhow!(
                "创建下载目录失败: {error}"
            )));
        }
        let source_path = task::TORRENT_SOURCE_NAME.to_string();
        if let Err(error) = tokio::fs::write(task_dir.join(&source_path), &staged.bytes).await {
            remove_dir_quiet(&task_dir).await;
            return Err(ApiError::Internal(anyhow::anyhow!(
                "写入种子文件失败: {error}"
            )));
        }

        let select_files = if selected.is_empty() {
            None
        } else {
            Some(
                selected
                    .iter()
                    .map(|index| index.to_string())
                    .collect::<Vec<_>>()
                    .join(","),
            )
        };
        let title = file_name
            .clone()
            .unwrap_or_else(|| staged.meta.name.clone());
        let inserted = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                kind: CollectKind::Torrent.as_str().to_string(),
                source: "upload".to_string(),
                provider: None,
                video_id: None,
                // 种子任务没有来源 URL，空串占位；来源回填会跳过空 URL。
                url: String::new(),
                url_key: String::new(),
                referer: non_empty(selection.options.referer),
                user_agent: non_empty(selection.options.user_agent),
                cookie: non_empty(selection.options.cookie),
                title: Some(title),
                uploader: None,
                duration_ms: None,
                thumbnail_url: None,
                quality: CollectQuality::Best.as_str().to_string(),
                format_id: None,
                resolver_id: RESOLVER_TORRENT.to_string(),
                quality_id: Some(QUALITY_ORIGINAL.to_string()),
                resolver_options_json: None,
                engine: task::ENGINE_ARIA2.to_string(),
                file_name,
                file_type,
                extension,
                source_path: Some(source_path),
                select_files,
                shot_kind: None,
                stream_url: None,
                stream_protocol: None,
            },
        )
        .await;
        match inserted {
            Ok(row) => Ok(self.to_dto(row)),
            Err(error) => {
                remove_dir_quiet(&task_dir).await;
                Err(ApiError::Internal(error))
            }
        }
    }

    /// 截图任务：前端把 PNG 编成 base64 提交，这里解码校验后先落盘到任务目录，
    /// 入队由 `screenshot_runner` 负责 `create_screenshot` 入库（保留 `capture_kind`）。
    async fn create_screenshot_task(
        &self,
        library_id: &str,
        selection: ScreenshotSelection,
        file_name: Option<String>,
        file_type: Option<String>,
        extension: Option<String>,
    ) -> Result<DownloadTaskDTO, ApiError> {
        let bytes = decode_screenshot_base64(&selection.base64)?;
        crate::assets::screenshot::inspect_png(&bytes)?;

        let lib = self.resolve_library(library_id).await?;
        let kind = match selection.shot_kind.as_deref() {
            Some("region") => CaptureKind::Region,
            _ => CaptureKind::Page,
        };
        let page_url = selection
            .page_url
            .as_deref()
            .map(str::trim)
            .filter(|url| url.starts_with("http://") || url.starts_with("https://"))
            .map(str::to_string);
        let title = non_empty(selection.title).or_else(|| file_name.clone());

        let id = uuid::Uuid::now_v7().to_string();
        let task_dir = self.aria2_task_dir_for(&lib, &id);
        if let Err(error) = tokio::fs::create_dir_all(&task_dir).await {
            return Err(ApiError::Internal(anyhow::anyhow!(
                "创建截图任务目录失败: {error}"
            )));
        }
        if let Err(error) =
            tokio::fs::write(task_dir.join(task::SCREENSHOT_SOURCE_NAME), &bytes).await
        {
            remove_dir_quiet(&task_dir).await;
            return Err(ApiError::Internal(anyhow::anyhow!(
                "写入截图文件失败: {error}"
            )));
        }

        // 任务去重键按内容哈希：同一张图重复截图不会同时排多个任务。
        let mut hasher = DefaultHasher::new();
        bytes.hash(&mut hasher);
        let url_key = format!("screenshot:{:016x}", hasher.finish());

        let inserted = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                kind: CollectKind::Screenshot.as_str().to_string(),
                source: "upload".to_string(),
                provider: page_url
                    .as_deref()
                    .and_then(infer_provider)
                    .map(|value| value.as_str().to_string()),
                video_id: None,
                url: page_url.unwrap_or_default(),
                url_key,
                referer: non_empty(selection.options.referer),
                user_agent: non_empty(selection.options.user_agent),
                cookie: None,
                title,
                uploader: None,
                duration_ms: None,
                thumbnail_url: None,
                quality: CollectQuality::Best.as_str().to_string(),
                format_id: None,
                resolver_id: "screenshot".to_string(),
                quality_id: Some(QUALITY_ORIGINAL.to_string()),
                resolver_options_json: None,
                engine: task::ENGINE_SCREENSHOT.to_string(),
                file_name,
                file_type,
                extension: extension.or_else(|| Some("png".to_string())),
                source_path: Some(task::SCREENSHOT_SOURCE_NAME.to_string()),
                select_files: None,
                shot_kind: Some(kind.as_str().to_string()),
                stream_url: None,
                stream_protocol: None,
            },
        )
        .await;
        match inserted {
            Ok(row) => Ok(self.to_dto(row)),
            Err(error) => {
                remove_dir_quiet(&task_dir).await;
                Err(ApiError::Internal(error))
            }
        }
    }

    pub async fn list(&self) -> Result<Vec<DownloadTaskDTO>, ApiError> {
        let rows = task::list(&self.global, LIST_LIMIT)
            .await
            .map_err(ApiError::Internal)?;
        Ok(rows.iter().map(|row| self.to_dto(row.clone())).collect())
    }

    /// 单条 DTO，用内存里的实时进度覆盖 DB 快照。
    fn to_dto(&self, row: task::TaskRow) -> DownloadTaskDTO {
        let live = {
            let guard = self.inner.lock().expect("collect inner poisoned");
            guard.live.get(&row.id).map(|live| {
                let (done, total) = live.bytes();
                (
                    live.high_water,
                    done,
                    total,
                    live.speed_bps,
                    live.duration_ms,
                )
            })
        };

        let (progress, done, total, speed, live_duration) = match live {
            // 刚 resume 还没收到第一行进度：进度条用内存的高水位，
            // 字节数先用 DB 里的值，避免出现「70% + 0 B / 0 B」这种自相矛盾
            Some((progress, 0, 0, speed, duration_ms)) => (
                progress,
                row.bytes_downloaded.max(0) as u64,
                row.bytes_total.max(0) as u64,
                speed,
                duration_ms,
            ),
            Some((progress, done, total, speed, duration_ms)) => {
                (progress, done, total, speed, duration_ms)
            }
            None => (
                row.progress as f32,
                row.bytes_downloaded.max(0) as u64,
                row.bytes_total.max(0) as u64,
                None,
                None,
            ),
        };

        let state = parse_state(&row.state);
        // 剩余时间只在真正下载且有总量时给，避免出现「还剩 0 秒」这种假信息
        let eta_seconds = match (speed, total, done) {
            (Some(speed), total, done)
                if speed > 0 && total > done && state == DownloadStateDto::Downloading =>
            {
                Some((total - done) / speed)
            }
            _ => None,
        };

        DownloadTaskDTO {
            id: row.id,
            library_id: row.library_id,
            kind: if row.kind.trim().is_empty() {
                CollectKind::Ytdlp.as_str().to_string()
            } else {
                row.kind
            },
            source: row.source,
            provider: row.provider,
            video_id: row.video_id,
            url: row.url,
            title: row.title,
            uploader: row.uploader,
            duration_ms: live_duration.or(row.duration_ms),
            thumbnail_url: row.thumbnail_url,
            quality: row.quality,
            resolver_id: Some(row.resolver_id),
            quality_id: row.quality_id,
            engine: if row.engine.trim().is_empty() {
                task::ENGINE_YTDLP.to_string()
            } else {
                row.engine
            },
            file_name: row.file_name,
            file_type: row.file_type,
            extension: row.extension,
            state,
            progress,
            bytes_downloaded: done,
            bytes_total: total,
            speed_bps: speed,
            eta_seconds,
            error: row.error_message,
            file_path: row.file_path,
            asset_id: row.asset_id,
            created_at: row.created_at,
            updated_at: row.updated_at,
            started_at: row.started_at,
            finished_at: row.finished_at,
        }
    }

    pub async fn pause(&self, id: &str) -> Result<(), ApiError> {
        let row = self.fetch(id).await?;
        let state = parse_state(&row.state);
        if !state.is_active() {
            return Err(ApiError::DownloadTaskState(format!(
                "当前状态 {:?} 不能暂停",
                state
            )));
        }
        let control = self.control(id).ok_or_else(|| {
            ApiError::DownloadTaskState("下载进程还没有起来，稍后再试".to_string())
        })?;
        self.mark_live_user_stopped(&row).await;
        control.pause.store(true, Ordering::SeqCst);
        // 直播录制由 runner 向 ffmpeg 写 `q` 优雅收尾，强杀容易留下打不开的半成品。
        if row.engine != task::ENGINE_FFMPEG {
            if let Some(pid) = control.pid() {
                kill_tree(pid);
            }
        }
        // runner 收到进程退出后会写 paused；这里先把进度落库，界面不回退
        self.flush_one(id).await;
        Ok(())
    }

    pub async fn resume(&self, id: &str) -> Result<(), ApiError> {
        let row = self.fetch(id).await?;
        let state = parse_state(&row.state);
        if !matches!(state, DownloadStateDto::Paused | DownloadStateDto::Failed) {
            return Err(ApiError::DownloadTaskState(format!(
                "当前状态 {:?} 不能继续",
                state
            )));
        }
        match row.engine.as_str() {
            task::ENGINE_HTTP => {}
            task::ENGINE_ARIA2 => {
                if self.tools.executable(ToolId::Aria2).is_none() {
                    return Err(ApiError::ToolNotReady {
                        tool: "aria2-next".to_string(),
                        hint: "去 设置 → 外部工具 下载安装".to_string(),
                    });
                }
            }
            task::ENGINE_GALLERYDL => {
                if self.tools.executable(ToolId::GalleryDl).is_none() {
                    return Err(ApiError::ToolNotReady {
                        tool: "gallery-dl".to_string(),
                        hint: "去 设置 → 外部工具 下载安装".to_string(),
                    });
                }
            }
            task::ENGINE_FFMPEG => {
                if self.tools.executable(ToolId::Ffmpeg).is_none() {
                    return Err(ApiError::ToolNotReady {
                        tool: "ffmpeg".to_string(),
                        hint: "直播录制需要 ffmpeg，去 设置 → 外部工具 安装".to_string(),
                    });
                }
            }
            _ => {
                if self.tools.executable(ToolId::YtDlp).is_none() {
                    return Err(ApiError::ToolNotReady {
                        tool: "yt-dlp".to_string(),
                        hint: "去 设置 → 外部工具 下载安装".to_string(),
                    });
                }
            }
        }
        if row.kind == CollectKind::Live.as_str() || row.engine == task::ENGINE_FFMPEG {
            self.restart_live_task(id).await?;
            return Ok(());
        }
        let requeued = task::requeue(&self.global, id)
            .await
            .map_err(ApiError::Internal)?;
        if !requeued {
            return Err(ApiError::DownloadTaskState(
                "状态已变化，请刷新后重试".to_string(),
            ));
        }
        self.ensure_task_lib(id).await;
        self.emit_task(id, DownloadStateDto::Queued, row.progress as f32);
        Ok(())
    }

    pub async fn cancel(&self, id: &str) -> Result<(), ApiError> {
        let row = self.fetch(id).await?;
        let state = parse_state(&row.state);
        if state.is_terminal() {
            return Err(ApiError::DownloadTaskState(format!(
                "当前状态 {:?} 不能取消",
                state
            )));
        }
        self.mark_live_user_stopped(&row).await;

        if state.is_active() {
            if let Some(control) = self.control(id) {
                control.cancel.store(true, Ordering::SeqCst);
                if let Some(pid) = control.pid() {
                    kill_tree(pid);
                }
                // runner 会写 cancelled 并清半成品
                return Ok(());
            }
        }

        // 排队中 / 已暂停：没有进程，直接收尾
        self.cleanup_partials(&row).await;
        task::set_state(&self.global, id, task::STATE_CANCELLED, true)
            .await
            .map_err(ApiError::Internal)?;
        self.ensure_task_lib(id).await;
        self.emit_task(id, DownloadStateDto::Cancelled, self.cached_progress(id));
        self.drop_control(id);
        Ok(())
    }

    pub async fn remove(&self, id: &str) -> Result<(), ApiError> {
        let row = self.fetch(id).await?;
        let removed = task::remove(&self.global, id)
            .await
            .map_err(ApiError::Internal)?;
        if !removed {
            return Err(ApiError::DownloadTaskState(
                "正在下载的任务不能删除，请先取消".to_string(),
            ));
        }
        self.cleanup_partials(&row).await;
        self.drop_control(id);
        if row.kind == CollectKind::Live.as_str() {
            let bound = watch::get_active_session_by_task(&self.global, id)
                .await
                .ok()
                .flatten();
            let _ = watch::detach_session_task(&self.global, id).await;
            if let Some(session) = bound {
                if let Ok(Some(target)) =
                    watch::get_target(&self.global, &session.watch_target_id).await
                {
                    if target.last_live_status.as_deref() == Some("live") {
                        match self.start_live_recording(&target.id).await {
                            Ok(_) => {}
                            Err(error) => {
                                tracing::warn!(task_id = %id, error = %format!("{error:#}"), "删除直播任务后重新开录失败");
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    async fn fetch(&self, id: &str) -> Result<task::TaskRow, ApiError> {
        task::get(&self.global, id)
            .await
            .map_err(ApiError::Internal)?
            .ok_or(ApiError::DownloadTaskNotFound)
    }
}

// ============================ 辅助 ============================

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// 用户给定的文件名：清洗掉路径分隔符与非法字符；只剩占位符时视为未给。
fn normalize_file_name(raw: Option<&str>) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    let sanitized = download::sanitize_filename(raw);
    (sanitized != "_" && !sanitized.is_empty()).then_some(sanitized)
}

/// 文件类型分类：自由文本，只做长度与空白清洗。
fn normalize_file_type(raw: Option<&str>) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    let value: String = raw
        .chars()
        .filter(|ch| !ch.is_control())
        .take(32)
        .collect::<String>()
        .trim()
        .to_ascii_lowercase();
    (!value.is_empty()).then_some(value)
}

/// 后缀名：去掉前导点、小写；只接受字母数字（防止拼路径或命令行参数）。
fn normalize_extension(raw: Option<&str>) -> Result<Option<String>, ApiError> {
    let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let ext = raw.trim_start_matches('.').to_ascii_lowercase();
    if ext.is_empty() || ext.len() > 16 || !ext.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return Err(ApiError::InvalidRequest(format!("后缀名非法: {raw}")));
    }
    Ok(Some(ext))
}

/// HEAD 结果（或 URL 后缀）是否表明这是直链而不是页面。
/// 只用于决定要不要命中 yt-dlp 解析缓存；真正的判型由 DirectResolver 负责。
fn looks_like_direct_response(url: &str, remote: Option<&aria2_runner::RemoteProbe>) -> bool {
    let content_type = remote.and_then(|probe| probe.content_type.as_deref());
    match download::classify_content_type(content_type) {
        download::ResponseKind::Image
        | download::ResponseKind::Audio
        | download::ResponseKind::Video
        | download::ResponseKind::Document => true,
        download::ResponseKind::Unknown => probe::looks_like_direct_file(url),
        download::ResponseKind::Html | download::ResponseKind::Stream => false,
    }
}

/// 把解析链的结构化失败翻译回原有 HTTP 错误语义。
/// 文案尽量沿用旧分支，避免前端和浏览器扩展感知到切换。
fn resolver_failures_to_api(
    failures: Vec<ResolverFailure>,
    remote: Option<&aria2_runner::RemoteProbe>,
) -> ApiError {
    if failures.is_empty() {
        return ApiError::UpstreamUnavailable(probe::with_remote_hint(
            "无法解析此链接".to_string(),
            remote,
        ));
    }

    // 所有 Resolver 都只是「工具没装」：沿用原来的 ToolNotReady 提示。
    if failures
        .iter()
        .all(|failure| matches!(&failure.error, ResolverError::ToolMissing { .. }))
    {
        let tool = match &failures[0].error {
            ResolverError::ToolMissing { tool } => tool.clone(),
            _ => unreachable!(),
        };
        return ApiError::ToolNotReady {
            tool,
            hint: "去 设置 → 外部工具 下载安装（图集类站点需 gallery-dl）".to_string(),
        };
    }

    // 流媒体分片：与 probe 入口的直拒文案保持一致。
    if failures.iter().any(|failure| {
        matches!(
            &failure.error,
            ResolverError::Unsupported { feature: "stream" }
        )
    }) {
        return ApiError::InvalidRequest(
            "这是流媒体分片地址，请粘贴对应的页面链接再解析".to_string(),
        );
    }

    if let Some(failure) = failures
        .iter()
        .find(|failure| matches!(&failure.error, ResolverError::InvalidRequest(_)))
    {
        return match &failure.error {
            ResolverError::InvalidRequest(message) => ApiError::InvalidRequest(message.clone()),
            _ => unreachable!(),
        };
    }

    let detail = failures
        .iter()
        .map(|failure| {
            format!(
                "{}: {}",
                failure.resolver_id,
                describe_resolver_error(&failure.error)
            )
        })
        .collect::<Vec<_>>()
        .join("；");
    ApiError::UpstreamUnavailable(probe::with_remote_hint(detail, remote))
}

/// 旧文案对齐：ToolMissing / Timeout 在 server 侧有固定的用户提示。
fn describe_resolver_error(error: &ResolverError) -> String {
    match error {
        ResolverError::ToolMissing { tool } => format!("未安装 {tool}"),
        ResolverError::Timeout { secs } => {
            format!("解析超时（{secs} 秒）：这个地址可能不是媒体页，或站点响应太慢")
        }
        other => other.to_string(),
    }
}

/// `now + duration` 的 RFC3339（UTC）。
fn rfc3339_after(duration: Duration) -> String {
    use time::format_description::well_known::Rfc3339;
    let target =
        time::OffsetDateTime::now_utc() + time::Duration::seconds(duration.as_secs() as i64);
    target.format(&Rfc3339).unwrap_or_else(|_| now_rfc3339())
}

fn to_engine(provider: CollectProvider) -> Provider {
    match provider {
        CollectProvider::Bilibili => Provider::Bilibili,
        CollectProvider::Youtube => Provider::Youtube,
    }
}

fn to_quality(quality: &str) -> Quality {
    Quality::parse_loose(Some(quality))
}

fn parse_state(raw: &str) -> DownloadStateDto {
    match raw {
        task::STATE_PREPARING => DownloadStateDto::Preparing,
        task::STATE_DOWNLOADING => DownloadStateDto::Downloading,
        task::STATE_PAUSED => DownloadStateDto::Paused,
        task::STATE_COMPLETED => DownloadStateDto::Completed,
        task::STATE_FAILED => DownloadStateDto::Failed,
        task::STATE_CANCELLED => DownloadStateDto::Cancelled,
        _ => DownloadStateDto::Queued,
    }
}

fn map_hit(hit: &SearchHit, provider: CollectProvider) -> CollectSearchItemDTO {
    CollectSearchItemDTO {
        id: hit.id.clone(),
        title: hit.title.clone(),
        url: hit.url.clone(),
        provider: provider.as_str().to_string(),
        uploader: hit.uploader.clone(),
        duration_ms: hit.duration_ms,
        view_count: hit.view_count,
        thumbnail_url: hit.thumbnail_url.clone(),
    }
}

/// 从 URL 猜来源。猜不出就 `None`，直链照样能下。
fn infer_provider(url: &str) -> Option<CollectProvider> {
    let lower = url.to_ascii_lowercase();
    if lower.contains("bilibili.com") || lower.contains("b23.tv") {
        Some(CollectProvider::Bilibili)
    } else if lower.contains("youtube.com") || lower.contains("youtu.be") {
        Some(CollectProvider::Youtube)
    } else {
        None
    }
}

/// 采集任务 URL 规范化：B 站 / YouTube 页去掉 query/fragment，避免同片反复入队。
fn canonicalize_collect_url(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let host_path = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .unwrap_or(lower.as_str());
    let host = host_path.split(['/', '?', '#']).next().unwrap_or("");
    let path = host_path
        .find('/')
        .map(|i| &host_path[i..])
        .unwrap_or("")
        .split(['?', '#'])
        .next()
        .unwrap_or("");
    let strip_tracking = (host.contains("bilibili.com") && path.contains("/video/"))
        || (host.contains("youtube.com") && path.starts_with("/watch"))
        || host == "youtu.be"
        || host.ends_with(".youtu.be");
    if !strip_tracking {
        return raw.to_string();
    }
    // Keep original scheme/host/path casing; drop query + fragment.
    let end = raw.find(['?', '#']).unwrap_or(raw.len());
    raw[..end].to_string()
}

fn is_live_page_url(url: &str) -> bool {
    url.to_ascii_lowercase().contains("live.bilibili.com/")
}

/// 下载目录里以某前缀开头的文件（重启后清理半成品用）。

async fn scan_by_prefix(dir: &FsPath, prefix: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(_) => return names,
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(prefix) {
            if let Ok(path) = entry.path().into_os_string().into_string() {
                names.push(path);
            }
        }
    }
    names
}

async fn remove_file_quiet(path: &FsPath) {
    if let Err(error) = tokio::fs::remove_file(path).await {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(path = %path.display(), error = %error, "删除半成品失败");
        }
    }
}

async fn remove_dir_quiet(path: &FsPath) {
    if let Err(error) = tokio::fs::remove_dir_all(path).await {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(path = %path.display(), error = %error, "删除字幕暂存目录失败");
        }
    }
}

/// 杀掉整个进程树：yt-dlp 会拉 ffmpeg 做合并，只杀父进程会留孤儿。
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let result = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        if let Err(error) = result {
            tracing::warn!(pid, error = %error, "taskkill 失败");
        }
    }
    #[cfg(not(windows))]
    {
        let result = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        if let Err(error) = result {
            tracing::warn!(pid, error = %error, "kill 失败");
        }
    }
}

/// 入库后按路径回查素材 id。
async fn find_asset_id_by_path(db: &Db, file_path: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>(
        "SELECT id FROM assets WHERE file_path = ? AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(file_path)
    .fetch_optional(db.pool())
    .await
    .ok()
    .flatten()
}

// ============================ HTTP ============================

fn invalid_json(rejection: JsonRejection) -> ApiError {
    ApiError::InvalidRequest(rejection.body_text())
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    q: Option<String>,
    provider: Option<String>,
    limit: Option<u32>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(COLLECT_PATH, get(get_status))
        .route(COLLECT_SEARCH_PATH, get(do_search))
        .route(COLLECT_PROBE_PATH, post(do_probe))
        .route(
            COLLECT_PROBE_TORRENT_PATH,
            post(do_probe_torrent).layer(DefaultBodyLimit::max(torrent::MAX_TORRENT_BYTES)),
        )
        // 任务控制（pause/resume/cancel/delete）统一走 `/api/tasks/{id}/…`。
        // 截图任务带 base64 PNG，单独放宽这个路由的 body 上限。
        .route(
            COLLECT_TASKS_PATH,
            get(list_tasks)
                .post(create_task)
                .layer(DefaultBodyLimit::max(TASK_BODY_LIMIT)),
        )
        // 订阅（播放列表监听）。
        .route(
            COLLECT_SUBSCRIPTIONS_PATH,
            get(list_subscriptions).post(create_subscription),
        )
        .route(
            COLLECT_SUBSCRIPTION_BY_ID_PATH,
            axum::routing::patch(update_subscription).delete(delete_subscription),
        )
        .route(
            COLLECT_SUBSCRIPTION_SESSIONS_PATH,
            get(list_subscription_sessions),
        )
        .route(
            "/api/collect/subscriptions/{id}/check",
            post(check_subscription_now),
        )
        .route(
            COLLECT_SUBSCRIPTION_RECORD_PATH,
            post(start_subscription_record),
        )
}

async fn get_status(State(state): State<AppState>) -> Json<CollectStatusDTO> {
    Json(state.collect.status().await)
}

async fn do_search(
    State(state): State<AppState>,
    payload: Result<Query<SearchQuery>, QueryRejection>,
) -> Result<Json<CollectSearchResponseDTO>, ApiError> {
    let Query(query) =
        payload.map_err(|rejection| ApiError::InvalidRequest(rejection.body_text()))?;
    let keyword = query
        .q
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::InvalidRequest("缺少搜索关键词 q".to_string()))?;
    if keyword.chars().count() > 100 {
        return Err(ApiError::InvalidRequest("关键词太长".to_string()));
    }

    let provider = CollectProvider::parse_loose(query.provider.as_deref());
    let limit = model_runtime::clamp_limit(query.limit);
    let response = state.collect.search(provider, keyword, limit).await?;
    Ok(Json(response))
}

async fn list_tasks(State(state): State<AppState>) -> Result<Json<Vec<DownloadTaskDTO>>, ApiError> {
    Ok(Json(state.collect.list().await?))
}

/// `POST /api/collect/probe`：解析用户粘贴的链接（只读）。
async fn do_probe(
    State(state): State<AppState>,
    payload: Result<Json<ProbeRequest>, JsonRejection>,
) -> Result<Json<ProbeResponseDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    if request.url.trim().is_empty() {
        return Err(ApiError::InvalidRequest("缺少链接 url".to_string()));
    }
    Ok(Json(state.collect.probe(request).await?))
}

/// `POST /api/collect/probe/torrent`：上传 `.torrent` 原始字节，解析文件列表并暂存。
async fn do_probe_torrent(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Json<ProbeResponseDTO>, ApiError> {
    if body.is_empty() {
        return Err(ApiError::InvalidRequest("种子文件为空".to_string()));
    }
    Ok(Json(state.collect.probe_torrent(body.to_vec())?))
}

// ============ 订阅（Step 4） ============

/// 直播间列表上的派生状态：开播看最近一次检查，录制看绑定任务。
struct LiveWatchView {
    is_live: bool,
    is_recording: bool,
    user_stopped: bool,
    current_session_id: Option<String>,
    current_task_id: Option<String>,
    session_count: i64,
}

/// DTO 转换：播放列表看条目统计，直播间看检查结果、录制任务与历史场次数。
fn subscription_dto(
    row: watch::WatchTargetRow,
    counts: (i64, i64, i64),
    live: LiveWatchView,
) -> SubscribeTargetDTO {
    let kind = if row.kind == watch::KIND_LIVE {
        SubscribeKind::Live
    } else {
        SubscribeKind::Playlist
    };
    SubscribeTargetDTO {
        id: row.id,
        kind,
        resolver_id: row.resolver_id,
        source_url: row.source_url,
        title: row.title,
        library_id: row.library_id,
        enabled: row.enabled != 0,
        interval_seconds: row.interval_seconds,
        priority: row.priority,
        last_checked_at: row.last_checked_at,
        last_error: row.last_error,
        consecutive_failures: row.consecutive_failures,
        total_entries: counts.0,
        queued_entries: counts.1,
        failed_entries: counts.2,
        is_live: live.is_live,
        is_recording: live.is_recording,
        user_stopped: live.user_stopped,
        current_task_id: live.current_task_id,
        current_session_id: live.current_session_id,
        session_count: live.session_count,
        created_at: row.created_at,
    }
}

/// 组装完整订阅 DTO（查条目统计 + 直播场次状态）。
async fn subscription_dto_for(
    state: &AppState,
    row: watch::WatchTargetRow,
) -> Result<SubscribeTargetDTO, ApiError> {
    let counts = subscription_counts(state, &row.id)
        .await
        .map_err(ApiError::Internal)?;
    let live = if row.kind == watch::KIND_LIVE {
        live_watch_view(state, &row).await?
    } else {
        LiveWatchView {
            is_live: false,
            is_recording: false,
            user_stopped: false,
            current_session_id: None,
            current_task_id: None,
            session_count: 0,
        }
    };
    Ok(subscription_dto(row, counts, live))
}

async fn live_watch_view(
    state: &AppState,
    row: &watch::WatchTargetRow,
) -> Result<LiveWatchView, ApiError> {
    let active = watch::get_active_session(&state.collect.db(), &row.id)
        .await
        .map_err(ApiError::Internal)?;
    let total = watch::count_sessions(&state.collect.db(), &row.id)
        .await
        .map_err(ApiError::Internal)?;
    let current_task_id = active.as_ref().and_then(|session| session.task_id.clone());
    let task_state = match current_task_id.as_deref() {
        Some(task_id) => task::get(&state.collect.db(), task_id)
            .await
            .map_err(ApiError::Internal)?
            .map(|task| task.state),
        None => None,
    };
    let user_stopped = active.as_ref().is_some_and(|session| session.user_stopped != 0);
    let is_recording = active.as_ref().is_some_and(|session| {
        session.user_stopped == 0
            && task_state
                .as_deref()
                .is_some_and(watch::live_task_is_recording)
    });
    Ok(LiveWatchView {
        is_live: row.last_live_status.as_deref() == Some("live"),
        is_recording,
        user_stopped,
        current_session_id: active.map(|session| session.id),
        current_task_id,
        session_count: total,
    })
}

async fn create_subscription(
    State(state): State<AppState>,
    payload: Result<Json<CreateSubscribeRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<SubscribeTargetDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let raw = request.url.trim();
    if raw.is_empty() {
        return Err(ApiError::InvalidRequest("缺少订阅链接 url".to_string()));
    }
    let kind = request.kind;
    let kind_str = kind.as_str();
    let is_live = kind == SubscribeKind::Live;
    let url = model_runtime::validate_url(raw).map_err(ApiError::InvalidRequest)?;
    // 与 probe 同级风险：用户手输地址，走同一套私网拒绝。
    let target = crate::assets::import::ensure_public_url(&url).await?;
    let url = canonicalize_collect_url(target.as_str());
    let url_key = download::stable_url_key(&url);
    let library_id = state
        .collect
        .resolve_target_library_id(request.library_id.as_deref())
        .await?;

    let priority = request.priority.unwrap_or(0);
    if !(watch::PRIORITY_MIN..=watch::PRIORITY_MAX).contains(&priority) {
        return Err(ApiError::InvalidRequest(format!(
            "优先级需在 {} 到 {} 之间",
            watch::PRIORITY_MIN,
            watch::PRIORITY_MAX
        )));
    }
    if !is_live && priority != 0 {
        return Err(ApiError::InvalidRequest(
            "只有直播间订阅支持设置优先级".to_string(),
        ));
    }

    if let Some(existing) = watch::find_target_by_key(&state.collect.db(), kind_str, &url_key)
        .await
        .map_err(ApiError::Internal)?
    {
        // 已存在的订阅（例如建直播任务时自动登记的直播间）：本次若显式带优先级则同步更新，
        // 否则表单里选的「高 / 低」会被静默忽略；未带则保留原值。
        let existing = if request.priority.is_some() && existing.priority != priority {
            watch::set_priority(&state.collect.db(), &existing.id, priority)
                .await
                .map_err(ApiError::Internal)?;
            watch::get_target(&state.collect.db(), &existing.id)
                .await
                .map_err(ApiError::Internal)?
                .unwrap_or(existing)
        } else {
            existing
        };
        return Ok((
            StatusCode::OK,
            Json(subscription_dto_for(&state, existing).await?),
        ));
    }

    // 请求头先洗过再落库：CR/LF 会拼进 --add-header 造成参数注入。
    let mut headers = Vec::new();
    for (name, value) in &request.headers {
        let name = name.trim();
        let value = value.trim();
        if name.is_empty()
            || value.is_empty()
            || name.contains('\r')
            || name.contains('\n')
            || value.contains('\r')
            || value.contains('\n')
            || value.chars().count() > 4096
        {
            continue;
        }
        headers.push((name.to_string(), value.to_string()));
    }
    let headers_json = if headers.is_empty() {
        None
    } else {
        serde_json::to_string(&headers).ok()
    };
    let resolver_id = request
        .resolver_id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "ytdlp".to_string());

    let default_interval = scheduler::default_interval_seconds(state.collect.db(), is_live).await;
    let row = watch::insert_target(
        &state.collect.db(),
        watch::NewWatchTarget {
            kind: kind_str.to_string(),
            resolver_id,
            source_url: url,
            url_key,
            canonical_id: String::new(),
            title: request.title.filter(|value| !value.trim().is_empty()),
            library_id,
            quality_id: request.quality_id,
            format_id: request.format_id,
            headers_json,
            interval_seconds: request.interval_seconds.unwrap_or(default_interval).max(60),
            priority,
        },
    )
    .await
    .map_err(ApiError::Internal)?;

    // 建好就立即查一次：用户加订阅就是想马上看到结果，不该等下一轮轮询。
    if is_live {
        match state.collect.check_live_target(&row.id).await {
            Ok(outcome) => {
                if outcome.started {
                    state.collect.pump();
                }
                tracing::info!(target_id = %row.id, status = ?outcome.status, started = outcome.started, "直播间订阅创建并首次检查完成");
            }
            Err(error) => {
                // 检查失败已记录 last_error / 退避，订阅本身保留待下次重试。
                tracing::warn!(target_id = %row.id, error = %format!("{error:#}"), "直播间首次检查失败，保留订阅待重试");
            }
        }
    } else {
        let new_entries = state
            .collect
            .check_playlist_target(&row.id)
            .await
            .map_err(ApiError::Internal)?;
        tracing::info!(target_id = %row.id, new_entries, "订阅创建并首次检查完成");
        if new_entries > 0 {
            state.collect.pump();
        }
    }

    let fresh = watch::get_target(&state.collect.db(), &row.id)
        .await
        .map_err(ApiError::Internal)?
        .unwrap_or(row);
    Ok((
        StatusCode::CREATED,
        Json(subscription_dto_for(&state, fresh).await?),
    ))
}

async fn subscription_counts(state: &AppState, id: &str) -> anyhow::Result<(i64, i64, i64)> {
    let rows = watch::list_entries(&state.collect.db(), id).await?;
    let queued = rows
        .iter()
        .filter(|e| e.state == watch::ENTRY_QUEUED || e.state == watch::ENTRY_COMPLETED)
        .count() as i64;
    let failed = rows
        .iter()
        .filter(|e| e.state == watch::ENTRY_FAILED)
        .count() as i64;
    Ok((rows.len() as i64, queued, failed))
}

/// `GET /api/collect/subscriptions` 查询参数：`?kind=playlist|live`，缺省返回全部类型。
#[derive(Debug, Deserialize)]
struct ListSubscriptionsQuery {
    kind: Option<String>,
}

async fn list_subscriptions(
    State(state): State<AppState>,
    payload: Result<Query<ListSubscriptionsQuery>, QueryRejection>,
) -> Result<Json<Vec<SubscribeTargetDTO>>, ApiError> {
    let query = payload
        .map(|Query(query)| query)
        .map_err(|rejection| ApiError::InvalidRequest(rejection.body_text()))?;
    let kind = query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|value| *value == watch::KIND_PLAYLIST || *value == watch::KIND_LIVE);
    let rows = watch::list_targets(&state.collect.db(), kind)
        .await
        .map_err(ApiError::Internal)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(subscription_dto_for(&state, row).await?);
    }
    Ok(Json(out))
}

/// `PATCH /api/collect/subscriptions/{id}?enabled=true|false&priority=10`。
/// 两个参数都可选，但至少给一个；`priority` 范围见 [`watch::PRIORITY_MIN`] / [`watch::PRIORITY_MAX`]。
#[derive(Debug, Deserialize)]
struct UpdateSubscribeQuery {
    enabled: Option<bool>,
    priority: Option<i64>,
}

async fn update_subscription(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Query<UpdateSubscribeQuery>, QueryRejection>,
) -> Result<Json<SubscribeTargetDTO>, ApiError> {
    let Query(query) =
        payload.map_err(|rejection| ApiError::InvalidRequest(rejection.body_text()))?;
    if query.enabled.is_none() && query.priority.is_none() {
        return Err(ApiError::InvalidRequest(
            "缺少 enabled 或 priority 参数".to_string(),
        ));
    }
    let target = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::InvalidRequest("订阅不存在".to_string()))?;
    if let Some(priority) = query.priority {
        if target.kind != watch::KIND_LIVE {
            return Err(ApiError::InvalidRequest(
                "只有直播间订阅支持设置优先级".to_string(),
            ));
        }
        if !(watch::PRIORITY_MIN..=watch::PRIORITY_MAX).contains(&priority) {
            return Err(ApiError::InvalidRequest(format!(
                "优先级需在 {} 到 {} 之间",
                watch::PRIORITY_MIN,
                watch::PRIORITY_MAX
            )));
        }
        watch::set_priority(&state.collect.db(), &id, priority)
            .await
            .map_err(ApiError::Internal)?;
    }
    if let Some(enabled) = query.enabled {
        watch::set_enabled(&state.collect.db(), &id, enabled)
            .await
            .map_err(ApiError::Internal)?;
    }
    let row = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .unwrap_or(target);
    subscription_dto_for(&state, row).await.map(Json)
}

async fn delete_subscription(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    watch::delete_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/collect/subscriptions/{id}/check`：忽略到期判断，立即检查一轮。
/// 按订阅类型分发：播放列表枚举新条目，直播间探测开播状态。
async fn check_subscription_now(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SubscribeTargetDTO>, ApiError> {
    let found = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::InvalidRequest("订阅不存在".to_string()))?;
    if found.kind == watch::KIND_LIVE {
        let outcome = state
            .collect
            .check_live_target(&id)
            .await
            .map_err(ApiError::Internal)?;
        tracing::info!(target_id = %id, status = ?outcome.status, started = outcome.started, "手动检查直播间完成");
        if outcome.started {
            state.collect.pump();
        }
    } else {
        let new_entries = state
            .collect
            .check_playlist_target(&id)
            .await
            .map_err(ApiError::Internal)?;
        tracing::info!(target_id = %id, new_entries, "手动检查订阅完成");
        if new_entries > 0 {
            state.collect.pump();
        }
    }
    let row = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::InvalidRequest("订阅不存在".to_string()))?;
    subscription_dto_for(&state, row).await.map(Json)
}

/// `POST /api/collect/subscriptions/{id}/record`：用户主动开始或重新开始本场录制。
async fn start_subscription_record(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SubscribeTargetDTO>, ApiError> {
    let found = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::InvalidRequest("订阅不存在".to_string()))?;
    if found.kind != watch::KIND_LIVE {
        return Err(ApiError::InvalidRequest("该订阅不是直播间类型".to_string()));
    }
    let outcome = state
        .collect
        .start_live_recording(&id)
        .await
        .map_err(|error| ApiError::InvalidRequest(error.to_string()))?;
    if outcome.status != hdm_resolver::LiveStatus::Live {
        return Err(ApiError::InvalidRequest(
            "直播间当前未开播，无法开始录制".to_string(),
        ));
    }
    if outcome.started {
        state.collect.pump();
    }
    let row = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::InvalidRequest("订阅不存在".to_string()))?;
    let dto = subscription_dto_for(&state, row).await?;
    if !dto.is_recording {
        return Err(ApiError::InvalidRequest(
            "直播间当前未能开始录制".to_string(),
        ));
    }
    Ok(Json(dto))
}

/// `GET /api/collect/subscriptions/{id}/sessions`：直播间历史场次（含当前活跃）。
async fn list_subscription_sessions(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<LiveSessionDTO>>, ApiError> {
    let row = watch::get_target(&state.collect.db(), &id)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::InvalidRequest("订阅不存在".to_string()))?;
    let sessions = watch::list_sessions(&state.collect.db(), &row.id)
        .await
        .map_err(ApiError::Internal)?;
    let mut items = Vec::with_capacity(sessions.len());
    for session in sessions {
        items.push(live_session_dto(&state, session).await?);
    }
    Ok(Json(items))
}

async fn live_session_dto(
    state: &AppState,
    row: watch::LiveSessionRow,
) -> Result<LiveSessionDTO, ApiError> {
    let task_state = match row.task_id.as_deref() {
        Some(task_id) => task::get(&state.collect.db(), task_id)
            .await
            .map_err(ApiError::Internal)?
            .map(|task| task.state),
        None => None,
    };
    Ok(LiveSessionDTO {
        id: row.id,
        watch_target_id: row.watch_target_id,
        session_key: row.session_key,
        status: row.status,
        task_id: row.task_id,
        task_state,
        user_stopped: row.user_stopped != 0,
        title: row.title,
        started_at: row.started_at,
        ended_at: row.ended_at,
        last_seen_live_at: row.last_seen_live_at,
    })
}

/// 解截图 base64：兼容 `data:image/png;base64,` 前缀与换行空白；先按编码长度粗筛上限。
fn decode_screenshot_base64(raw: &str) -> Result<Vec<u8>, ApiError> {
    let trimmed = raw.trim();
    let payload = trimmed
        .strip_prefix("data:")
        .and_then(|rest| rest.split_once(',').map(|(_, data)| data))
        .unwrap_or(trimmed);
    let cleaned: String = payload.chars().filter(|ch| !ch.is_whitespace()).collect();
    if cleaned.is_empty() {
        return Err(ApiError::InvalidRequest("截图内容为空".to_string()));
    }
    let max = crate::assets::screenshot::MAX_SCREENSHOT_BYTES;
    if cleaned.len() > (max / 3 + 1) * 4 + 4 {
        return Err(ApiError::FileTooLarge);
    }
    let bytes = B64
        .decode(cleaned.as_bytes())
        .map_err(|_| ApiError::InvalidRequest("截图不是合法的 base64".to_string()))?;
    if bytes.len() > max {
        return Err(ApiError::FileTooLarge);
    }
    Ok(bytes)
}

/// 原站请求头透传给 yt-dlp。值必须先洗：它会被拼进 `--add-header`，
/// CR/LF 就是参数注入；超长值多半是垃圾数据，直接丢。
/// 直链缓存 key：URL + 请求头指纹。只存 hash，签名 URL 与 Cookie 都不落明文。
fn direct_cache_key(url: &str, request: &ProbeRequest) -> String {
    let mut hasher = DefaultHasher::new();
    url.hash(&mut hasher);
    for value in [
        request.referer.as_deref().unwrap_or(""),
        request.cookie.as_deref().unwrap_or(""),
        request.user_agent.as_deref().unwrap_or(""),
    ] {
        value.trim().hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

fn probe_headers(request: &ProbeRequest) -> Vec<(String, String)> {
    let mut headers = Vec::new();
    for (name, value) in [
        ("Referer", request.referer.as_deref()),
        ("Cookie", request.cookie.as_deref()),
        ("User-Agent", request.user_agent.as_deref()),
    ] {
        let Some(trimmed) = value.map(str::trim).filter(|value| !value.is_empty()) else {
            continue;
        };
        if trimmed.chars().count() > 4096 || trimmed.contains('\r') || trimmed.contains('\n') {
            continue;
        }
        headers.push((name.to_string(), trimmed.to_string()));
    }
    headers
}

async fn create_task(
    State(state): State<AppState>,
    payload: Result<Json<CreateTaskRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<DownloadTaskDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let task = state.collect.create(request).await?;
    // 收到任务即开始下载：入队后立刻尝试起跑
    state.collect.pump();
    Ok((StatusCode::CREATED, Json(task)))
}

// 供 runner 使用：避免它去重复实现质量解析
pub(crate) fn quality_of(row: &task::TaskRow) -> Quality {
    to_quality(&row.quality)
}

#[cfg(test)]
mod tests {
    use super::*;
    use hdm_api_contract::TaskOptions;
    use std::path::Path as StdPath;

    #[tokio::test]
    async fn task_change_event_broadcasts_to_subscribers() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let mut rx = svc.event_sender().subscribe();
        svc.remember_task_lib("t1", "lib1");
        svc.emit_task("t1", DownloadStateDto::Downloading, 0.5);

        let event = rx.try_recv().expect("事件应广播到订户");
        assert_eq!(event.name(), hdm_api_contract::COLLECT_TASK_CHANGED_EVENT);
        let json = event.data_json();
        assert!(json.contains("\"task_id\":\"t1\""), "{json}");
        assert!(json.contains("\"library_id\":\"lib1\""), "{json}");
        assert!(json.contains("\"state\":\"downloading\""), "{json}");
    }

    #[tokio::test]
    async fn direct_probe_cache_is_keyed_by_headers() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let url = "https://a.com/pic/cover.awebp";
        let request = ProbeRequest {
            url: url.to_string(),
            ..Default::default()
        };
        let other = ProbeRequest {
            referer: Some("https://page.example/".to_string()),
            ..request.clone()
        };
        let key = direct_cache_key(url, &request);
        let other_key = direct_cache_key(url, &other);
        assert_ne!(key, other_key);

        svc.store_direct(
            key.clone(),
            probe::direct_content(url, Some(42), Some("image/webp")),
        );
        let hit = svc.cached_direct(&key).expect("同请求头应命中缓存");
        assert!(hit.cached);
        assert_eq!(hit.elapsed_ms, 0);
        assert_eq!(hit.extension.as_deref(), Some("webp"));
        assert!(svc.cached_direct(&other_key).is_none());
    }

    #[test]
    fn resolver_failures_map_all_tools_missing_to_tool_not_ready() {
        let failures = vec![
            ResolverFailure::new("ytdlp", ResolverError::tool_missing("yt-dlp")),
            ResolverFailure::new("gallerydl", ResolverError::tool_missing("gallery-dl")),
        ];
        match resolver_failures_to_api(failures, None) {
            ApiError::ToolNotReady { tool, hint } => {
                assert_eq!(tool, "yt-dlp");
                assert!(hint.contains("外部工具"));
            }
            other => panic!("unexpected error: {other}"),
        }
    }

    #[test]
    fn resolver_failures_keep_upstream_message_and_remote_hint() {
        let failures = vec![
            ResolverFailure::new("ytdlp", ResolverError::upstream("Video unavailable")),
            ResolverFailure::new("gallerydl", ResolverError::tool_missing("gallery-dl")),
        ];
        let remote = aria2_runner::RemoteProbe {
            status: Some(403),
            content_type: Some("text/html".to_string()),
            content_length: None,
        };
        let ApiError::UpstreamUnavailable(message) =
            resolver_failures_to_api(failures, Some(&remote))
        else {
            panic!("应为上游错误");
        };
        assert!(message.contains("ytdlp: Video unavailable"), "{message}");
        assert!(message.contains("远端拒绝访问"), "{message}");
    }

    #[test]
    fn resolver_failures_map_stream_to_invalid_request() {
        let failures = vec![ResolverFailure::new(
            "direct",
            ResolverError::unsupported("stream"),
        )];
        assert!(matches!(
            resolver_failures_to_api(failures, None),
            ApiError::InvalidRequest(_)
        ));
    }

    #[test]
    fn direct_response_detection_uses_content_type_then_url() {
        let html = aria2_runner::RemoteProbe {
            content_type: Some("text/html".to_string()),
            ..Default::default()
        };
        assert!(!looks_like_direct_response(
            "https://a.com/page",
            Some(&html)
        ));
        // HTML 页即使带视频后缀也不能当直链
        assert!(!looks_like_direct_response(
            "https://a.com/x.mp4",
            Some(&html)
        ));

        let unknown = aria2_runner::RemoteProbe::default();
        assert!(looks_like_direct_response(
            "https://a.com/x.mp4",
            Some(&unknown)
        ));
        assert!(!looks_like_direct_response(
            "https://a.com/watch?v=1",
            Some(&unknown)
        ));

        let image = aria2_runner::RemoteProbe {
            content_type: Some("image/webp".to_string()),
            ..Default::default()
        };
        assert!(looks_like_direct_response("https://a.com/x", Some(&image)));
    }

    async fn service(dir: &StdPath) -> Arc<CollectService> {
        // 采集任务在全局库，目录/库身份由 registry 解析。
        let app_dir = dir.join("app");
        let lib_root = dir.join("lib");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::create_dir_all(&lib_root).unwrap();
        let global = Db::connect_global(&app_dir.join("mediaforge.db"))
            .await
            .unwrap();
        let meta = crate::library::ensure_meta(&lib_root, Some("test")).unwrap();
        let root = crate::utils::path::normalize_for_db(&lib_root);
        crate::library::register(&global, &meta, &root)
            .await
            .unwrap();
        let app_config = Arc::new(crate::config::ServerConfig {
            app_dir: Some(app_dir.clone()),
            data_dir: app_dir.clone(),
            db_path: app_dir.join("mediaforge.db"),
            ..crate::config::ServerConfig::default()
        });
        let (events, _) = tokio::sync::broadcast::channel(16);
        let tools = Arc::new(
            model_runtime::ToolManager::new(dir.join("tools"), None).with_system_lookup(false),
        );
        let registry = Arc::new(crate::LibraryRegistry::new(
            global.clone(),
            app_config,
            events.clone(),
        ));
        registry.open(&lib_root, Some("test")).await.unwrap();
        // 请求不带 library_id 时会回落到默认库；不设这里 create / status 一律 LibraryNotFound。
        registry.set_default_library(&meta.id).await.unwrap();
        CollectService::new(global, tools, registry, events)
    }

    /// fixture 里唯一打开的库的 id：任务必须落在真实库上，
    /// 否则 `resolve_library` 找不到库，回填 / 目录解析全都会静默跳过。
    fn library_id_of(svc: &CollectService) -> String {
        svc.registry
            .all()
            .into_iter()
            .next()
            .expect("测试 fixture 应已打开一个库")
            .id()
            .to_string()
    }

    fn new_task(svc: &CollectService, url: &str) -> task::NewTask {
        task::NewTask {
            id: uuid::Uuid::now_v7().to_string(),
            library_id: library_id_of(svc),
            kind: CollectKind::Ytdlp.as_str().into(),
            source: "url".into(),
            provider: Some("bilibili".into()),
            video_id: Some("BV1xx".into()),
            url: url.into(),
            url_key: download::stable_url_key(url),
            referer: None,
            user_agent: None,
            cookie: None,
            title: Some("t".into()),
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            quality: "best".into(),
            format_id: None,
            resolver_id: RESOLVER_YTDLP.into(),
            quality_id: None,
            resolver_options_json: None,
            engine: task::ENGINE_YTDLP.into(),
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

    fn ytdlp_request(url: &str) -> CreateTaskRequest {
        CreateTaskRequest::Ytdlp(YtdlpSelection {
            url: url.into(),
            quality: None,
            format_id: None,
            title: None,
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            provider: None,
            is_live: false,
            options: TaskOptions::default(),
        })
    }

    #[tokio::test]
    async fn created_task_persists_resolver_and_quality_ids() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        // yt-dlp：quality_id 与 format_id 对齐（绕过工具检查，直接走 SQL 层）
        let mut t = new_task(&svc, "https://www.bilibili.com/video/BV1xx");
        t.format_id = Some("137+ba".to_string());
        t.quality_id = t.format_id.clone();
        let inserted = task::insert(&svc.global, t).await.unwrap();
        assert_eq!(inserted.resolver_id, RESOLVER_YTDLP);
        assert_eq!(inserted.quality_id.as_deref(), Some("137+ba"));
        let dto = svc.to_dto(inserted);
        assert_eq!(dto.resolver_id.as_deref(), Some(RESOLVER_YTDLP));
        assert_eq!(dto.quality_id.as_deref(), Some("137+ba"));

        // direct：没有档位，quality_id 为 original（建任务入口的赋值在 create_direct，
        // 这里走 SQL 层验证字段能正确落库与读回，避免测试环境做 DNS 解析）
        let mut t = new_task(&svc, "https://cdn.example.com/files/a.mp4");
        t.kind = CollectKind::Direct.as_str().into();
        t.resolver_id = RESOLVER_DIRECT.into();
        t.quality_id = Some(QUALITY_ORIGINAL.into());
        let inserted = task::insert(&svc.global, t).await.unwrap();
        assert_eq!(inserted.resolver_id, RESOLVER_DIRECT);
        assert_eq!(inserted.quality_id.as_deref(), Some(QUALITY_ORIGINAL));
    }

    #[tokio::test]
    async fn progress_is_monotonic_when_a_second_format_starts() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        // 视频轨下完：4MB / 4MB → 100%
        svc.on_progress(
            "t1",
            &ProgressLine {
                status: "downloading".into(),
                file: Some("a.f100022.mp4".into()),
                downloaded: Some(4_000_000),
                total: Some(4_000_000),
                total_estimate: None,
            },
        );
        let after_video = {
            let guard = svc.inner.lock().unwrap();
            guard.live.get("t1").map(|l| l.high_water).unwrap()
        };
        // 封顶 0.99：视频轨下完时音频还没开始，不能显示 100%
        assert!((after_video - 0.99).abs() < 1e-6);

        // 音频轨开始：总量变 5MB，真实比例掉到 80%，但高水位不能退
        svc.on_progress(
            "t1",
            &ProgressLine {
                status: "downloading".into(),
                file: Some("a.f30280.m4a".into()),
                downloaded: Some(0),
                total: Some(1_000_000),
                total_estimate: None,
            },
        );
        let (downloaded, total, progress) = {
            let guard = svc.inner.lock().unwrap();
            let live = guard.live.get("t1").unwrap();
            let (d, t) = live.bytes();
            (d, t, live.high_water)
        };
        assert_eq!(downloaded, 4_000_000);
        assert_eq!(total, 5_000_000);
        assert!(
            (progress - 0.99).abs() < 1e-6,
            "进度不能倒退，实际 {progress}"
        );

        // 音频轨下完 → 5MB / 5MB
        svc.on_progress(
            "t1",
            &ProgressLine {
                status: "downloading".into(),
                file: Some("a.f30280.m4a".into()),
                downloaded: Some(1_000_000),
                total: Some(1_000_000),
                total_estimate: None,
            },
        );
        let (downloaded, total) = {
            let guard = svc.inner.lock().unwrap();
            guard.live.get("t1").unwrap().bytes()
        };
        assert_eq!((downloaded, total), (5_000_000, 5_000_000));
    }

    #[tokio::test]
    async fn status_reports_missing_ytdlp_with_a_note() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let status = svc.status().await;
        assert!(!status.ready);
        assert!(status.ytdlp_version.is_none());
        assert!(status.note.is_some());
        assert!(status.download_dir.ends_with("downloads"));
        assert_eq!(status.max_concurrent, MAX_CONCURRENT as u32);
    }

    #[tokio::test]
    async fn create_rejects_option_like_url_and_missing_target() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let error = svc
            .create(CreateTaskRequest::Direct(DirectSelection {
                url: "--exec=calc".into(),
                options: TaskOptions::default(),
            }))
            .await
            .expect_err("必须拒绝看起来像选项的 URL");
        assert!(matches!(error, ApiError::InvalidRequest(_)));

        let error = svc
            .create(CreateTaskRequest::Direct(DirectSelection {
                url: "   ".into(),
                options: TaskOptions::default(),
            }))
            .await
            .expect_err("空 url 要报错");
        assert!(matches!(error, ApiError::InvalidRequest(_)));

        let error = svc
            .create(CreateTaskRequest::Torrent(TorrentSelection {
                token: "missing-token".into(),
                files: None,
                options: TaskOptions::default(),
            }))
            .await
            .expect_err("种子 token 不存在要报错");
        assert!(matches!(error, ApiError::InvalidRequest(_)));
    }

    #[tokio::test]
    async fn create_without_ytdlp_is_conflict_not_a_doomed_task() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let error = svc
            .create(ytdlp_request("https://www.bilibili.com/video/BV1xx"))
            .await
            .expect_err("没装 yt-dlp 时应当场拒绝");
        assert!(matches!(error, ApiError::ToolNotReady { .. }));

        // 也不该留下一条永远不会跑的任务
        let rows = task::list(svc.db(), 10).await.unwrap();
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn pause_requires_an_active_task() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let row = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1xx"),
        )
        .await
        .unwrap();
        assert_eq!(row.state, "queued");

        let error = svc.pause(&row.id).await.expect_err("排队中不能暂停");
        assert!(matches!(error, ApiError::DownloadTaskState(_)));

        // 继续也只对 paused / failed 生效
        let error = svc.resume(&row.id).await.expect_err("排队中不能「继续」");
        assert!(matches!(error, ApiError::DownloadTaskState(_)));
    }

    #[tokio::test]
    async fn resume_requeues_a_paused_task() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let row = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1xx"),
        )
        .await
        .unwrap();
        task::set_state(svc.db(), &row.id, task::STATE_PAUSED, false)
            .await
            .unwrap();

        // 没装 yt-dlp 时继续要被挡住（否则用户点完什么也不会发生）
        let error = svc.resume(&row.id).await.expect_err("缺工具要报错");
        assert!(matches!(error, ApiError::ToolNotReady { .. }));

        // 装好工具（这里只塞一个占位文件让 resolve 通过）后再继续
        let tool_dir = dir.path().join("tools").join("yt-dlp").join("9.9.9");
        std::fs::create_dir_all(&tool_dir).unwrap();
        std::fs::write(tool_dir.join(ToolId::YtDlp.exe_name()), b"stub").unwrap();
        std::fs::write(
            dir.path().join("tools").join("yt-dlp").join("current"),
            "9.9.9",
        )
        .unwrap();

        svc.resume(&row.id).await.expect("应当能继续");
        let row = task::get(svc.db(), &row.id).await.unwrap().unwrap();
        assert_eq!(row.state, "queued");
    }

    #[tokio::test]
    async fn stale_active_tasks_become_paused_on_restart() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let running = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1aa"),
        )
        .await
        .unwrap();
        let downloading = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1bb"),
        )
        .await
        .unwrap();
        let queued = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1cc"),
        )
        .await
        .unwrap();

        task::set_state(svc.db(), &running.id, task::STATE_PREPARING, false)
            .await
            .unwrap();
        task::set_state(svc.db(), &downloading.id, task::STATE_DOWNLOADING, false)
            .await
            .unwrap();

        let recovered = task::recover_stale(svc.db()).await.unwrap();
        assert_eq!(recovered, 2);

        let get = |id: &str| {
            let svc = svc.clone();
            let id = id.to_string();
            async move { task::get(svc.db(), &id).await.unwrap().unwrap() }
        };
        assert_eq!(get(&running.id).await.state, "paused");
        assert_eq!(get(&downloading.id).await.state, "paused");
        // 排队的不受影响，否则会白白打断用户排好的队列
        assert_eq!(get(&queued.id).await.state, "queued");
        assert!(get(&running.id).await.error_message.is_some());
    }

    #[tokio::test]
    async fn claim_is_sequential_and_marks_preparing() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        assert!(task::claim_next_queued(svc.db()).await.unwrap().is_none());

        let first = task::insert(svc.db(), new_task(&svc, "https://x/1"))
            .await
            .unwrap();
        let second = task::insert(svc.db(), new_task(&svc, "https://x/2"))
            .await
            .unwrap();

        let claimed = task::claim_next_queued(svc.db()).await.unwrap().unwrap();
        assert_eq!(claimed.id, first.id, "先创建的先跑");
        assert_eq!(claimed.state, "preparing");
        assert!(claimed.started_at.is_some());

        let claimed = task::claim_next_queued(svc.db()).await.unwrap().unwrap();
        assert_eq!(claimed.id, second.id);
        assert!(task::claim_next_queued(svc.db()).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn removing_an_active_task_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let row = task::insert(svc.db(), new_task(&svc, "https://x/1"))
            .await
            .unwrap();
        task::set_state(svc.db(), &row.id, task::STATE_DOWNLOADING, false)
            .await
            .unwrap();

        let error = svc.remove(&row.id).await.expect_err("下载中不能删");
        assert!(matches!(error, ApiError::DownloadTaskState(_)));

        task::set_state(svc.db(), &row.id, task::STATE_COMPLETED, true)
            .await
            .unwrap();
        svc.remove(&row.id).await.expect("完成后可以删");
        assert!(task::get(svc.db(), &row.id).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn cancelling_a_paused_task_clears_half_files() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        // 下载目录跟着库走：`{library_root}/downloads`，不是进程数据目录。
        let downloads = svc.download_dir_for(&library_ctx(&svc));
        std::fs::create_dir_all(&downloads).unwrap();

        let row = task::insert(svc.db(), new_task(&svc, "https://x/1"))
            .await
            .unwrap();
        task::set_state(svc.db(), &row.id, task::STATE_PAUSED, false)
            .await
            .unwrap();

        // 半成品：video_id 前缀 + .part
        let part = downloads.join("BV1xx.f100022.mp4.part");
        std::fs::write(&part, b"partial").unwrap();
        let noise = downloads.join("other.mp4");
        std::fs::write(&noise, b"keep me").unwrap();

        svc.cancel(&row.id).await.expect("暂停的任务可以直接取消");

        assert!(!part.exists(), "半成品应被清掉");
        assert!(noise.exists(), "别人的文件不能动");
        let row = task::get(svc.db(), &row.id).await.unwrap().unwrap();
        assert_eq!(row.state, "cancelled");
    }

    #[tokio::test]
    async fn search_without_tool_is_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let error = svc
            .search(CollectProvider::Bilibili, "猫", 3)
            .await
            .expect_err("没装 yt-dlp 搜不了");
        assert!(matches!(error, ApiError::ToolNotReady { .. }));
    }

    #[test]
    fn dto_maps_state_and_eta() {
        let row = task::TaskRow {
            id: "id".into(),
            library_id: "test-lib".into(),
            kind: "ytdlp".into(),
            source: "url".into(),
            provider: Some("bilibili".into()),
            video_id: None,
            url: "https://x".into(),
            url_key: "https://x".into(),
            referer: None,
            user_agent: None,
            cookie: None,
            title: None,
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            quality: "best".into(),
            format_id: None,
            resolver_id: RESOLVER_YTDLP.into(),
            quality_id: None,
            resolver_options_json: None,
            engine: task::ENGINE_YTDLP.into(),
            file_name: None,
            file_type: None,
            extension: None,
            source_path: None,
            select_files: None,
            shot_kind: None,
            stream_url: None,
            stream_protocol: None,
            state: "downloading".into(),
            progress: 0.5,
            bytes_downloaded: 50,
            bytes_total: 100,
            error_message: None,
            file_path: None,
            asset_id: None,
            attempts: 1,
            created_at: "t".into(),
            updated_at: "t".into(),
            started_at: None,
            finished_at: None,
        };
        assert_eq!(parse_state(&row.state), DownloadStateDto::Downloading);
        assert!(parse_state("garbage") == DownloadStateDto::Queued);
        assert!(!parse_state("paused").is_terminal());
        assert!(DownloadStateDto::Completed.is_terminal());
        assert!(DownloadStateDto::Downloading.is_active());
    }

    #[test]
    fn provider_is_inferred_from_url() {
        assert_eq!(
            infer_provider("https://www.bilibili.com/video/BV1"),
            Some(CollectProvider::Bilibili)
        );
        assert_eq!(
            infer_provider("https://b23.tv/abc"),
            Some(CollectProvider::Bilibili)
        );
        assert_eq!(
            infer_provider("https://youtu.be/abc"),
            Some(CollectProvider::Youtube)
        );
        assert_eq!(infer_provider("https://example.com/a.mp4"), None);
    }

    /// 测试里唯一打开的库上下文。
    fn library_ctx(svc: &CollectService) -> Arc<crate::LibraryContext> {
        svc.registry
            .all()
            .into_iter()
            .next()
            .expect("测试 fixture 应已打开一个库")
    }

    /// 测试里唯一打开的库的库内连接。
    ///
    /// `svc.db()` 是**全局库**（下载队列），`assets` 表在库内，两者不能混用。
    fn library_db(svc: &CollectService) -> Db {
        svc.registry
            .all()
            .into_iter()
            .next()
            .expect("测试 fixture 应已打开一个库")
            .db
            .clone()
    }

    /// 插一条最小素材行，只关心来源回填相关列。
    async fn insert_asset(svc: &CollectService, name: &str) -> String {
        let db = library_db(svc);
        let id = uuid::Uuid::now_v7().to_string();
        let now = now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, 'mp4', 0, ?, ?)",
        )
        .bind(&id)
        .bind(format!("C:/downloads/{name}"))
        .bind(name)
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    async fn source_of(svc: &CollectService, asset_id: &str) -> (Option<String>, Option<String>) {
        let db = library_db(svc);
        sqlx::query_as("SELECT source_url, platform_source FROM assets WHERE id = ?")
            .bind(asset_id)
            .fetch_one(db.pool())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn ingest_backfills_source_url_and_platform() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let asset = insert_asset(&svc, "BV1xx.mp4").await;
        let row = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1xx"),
        )
        .await
        .unwrap();

        svc.backfill_source(&row.id, &asset).await;

        let (url, platform) = source_of(&svc, &asset).await;
        assert_eq!(url.as_deref(), Some("https://www.bilibili.com/video/BV1xx"));
        assert_eq!(platform.as_deref(), Some("哔哩哔哩"));
    }

    #[tokio::test]
    async fn ingest_backfill_does_not_overwrite_user_edits() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let asset = insert_asset(&svc, "BV1yy.mp4").await;
        let db = library_db(&svc);
        sqlx::query(
            "UPDATE assets SET platform_source = '自己填的', source_url = 'https://example.com/a' WHERE id = ?",
        )
        .bind(&asset)
        .execute(db.pool())
        .await
        .unwrap();

        let row = task::insert(
            svc.db(),
            new_task(&svc, "https://www.bilibili.com/video/BV1yy"),
        )
        .await
        .unwrap();
        svc.backfill_source(&row.id, &asset).await;

        let (url, platform) = source_of(&svc, &asset).await;
        assert_eq!(url.as_deref(), Some("https://example.com/a"));
        assert_eq!(platform.as_deref(), Some("自己填的"));
    }

    #[tokio::test]
    async fn direct_link_task_has_no_platform_label() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let asset = insert_asset(&svc, "clip.mp4").await;

        let mut task = new_task(&svc, "https://example.com/a.mp4");
        task.provider = None;
        let row = task::insert(svc.db(), task).await.unwrap();

        svc.backfill_source(&row.id, &asset).await;

        let (url, platform) = source_of(&svc, &asset).await;
        assert_eq!(url.as_deref(), Some("https://example.com/a.mp4"));
        assert_eq!(platform, None, "识别不出站点时不要硬写平台名");
    }

    /// 回归：许可被借满时调低并发。
    ///
    /// 旧实现直接 `forget_permits`，借出去的收不回来、差额被丢掉：调低不生效，
    /// 调回时 `add_permits` 还会凭空翻倍。现在差额记进 `debt`，由 pump 逐个作废。
    #[tokio::test]
    async fn lowering_concurrency_while_saturated_converges_without_inflating() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        // 借满默认 8 个许可（真实 pump 也是这样把许可借出去的）。
        let held: Vec<_> = (0..MAX_CONCURRENT)
            .map(|_| Arc::clone(&svc.sem).try_acquire_owned().expect("permit"))
            .collect();
        assert_eq!(svc.sem.available_permits(), 0);

        // 借满时调低到 2：收不回的 6 个必须记账。
        svc.set_max_concurrent(2);
        assert_eq!(svc.max_concurrent(), 2);
        assert_eq!(
            svc.gate.lock().unwrap().debt,
            MAX_CONCURRENT - 2,
            "借出在外的许可收不回来，应记进 debt"
        );

        // 归还后模拟 pump 的下一轮：拿到就作废，逐个还债。
        drop(held);
        assert_eq!(svc.sem.available_permits(), MAX_CONCURRENT);
        let mut repaid = 0;
        while svc.consume_debt() {
            let permit = Arc::clone(&svc.sem)
                .try_acquire_owned()
                .expect("应有可用许可");
            permit.forget();
            repaid += 1;
        }
        assert_eq!(repaid, MAX_CONCURRENT - 2);
        assert_eq!(
            svc.sem.available_permits(),
            2,
            "还清欠账后可用许可应正好等于目标上限"
        );
        assert_eq!(svc.gate.lock().unwrap().debt, 0);
    }

    /// 直播任务建好后自动登记直播间监听，并把任务绑定到活跃场次；重复绑定不新增订阅。
    #[tokio::test]
    async fn live_task_auto_registers_target_and_binds_session() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;
        let url = "https://live.bilibili.com/12345";

        let first = task::insert(&svc.global, new_task(&svc, url))
            .await
            .unwrap();
        svc.bind_live_task(&svc.to_dto(first.clone()), None).await;

        let targets = watch::list_targets(&svc.global, Some(watch::KIND_LIVE))
            .await
            .unwrap();
        assert_eq!(targets.len(), 1, "应自动登记为直播间订阅");
        assert_eq!(targets[0].source_url, url);
        let session = watch::get_active_session(&svc.global, &targets[0].id)
            .await
            .unwrap()
            .expect("应创建活跃场次");
        assert_eq!(session.task_id.as_deref(), Some(first.id.as_str()));

        // 第二个任务复用同一订阅，且不覆盖已有场次的 task_id。
        let second = task::insert(&svc.global, new_task(&svc, url))
            .await
            .unwrap();
        svc.bind_live_task(&svc.to_dto(second), None).await;

        assert_eq!(
            watch::list_targets(&svc.global, Some(watch::KIND_LIVE))
                .await
                .unwrap()
                .len(),
            1,
            "同一 url_key 不应重复登记订阅"
        );
        let still = watch::get_active_session(&svc.global, &targets[0].id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(still.id, session.id);
        assert_eq!(still.task_id.as_deref(), Some(first.id.as_str()));

        // 上一场任务结束后，新任务改绑到同一活跃场次。
        task::set_state(&svc.global, &first.id, task::STATE_COMPLETED, true)
            .await
            .unwrap();
        let third = task::insert(&svc.global, new_task(&svc, url))
            .await
            .unwrap();
        svc.bind_live_task(&svc.to_dto(third.clone()), None).await;
        let rebound = watch::get_active_session(&svc.global, &targets[0].id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rebound.task_id.as_deref(), Some(third.id.as_str()));
    }
}
