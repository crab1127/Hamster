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
pub mod probe;
pub mod runner;
pub mod search;
pub mod task;

use std::{
    collections::{HashMap, HashSet},
    path::{Path as FsPath, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use axum::{
    extract::{
        rejection::{JsonRejection, QueryRejection},
        Path, Query, State,
    },
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    CollectProvider, CollectQuality, CollectSearchItemDTO, CollectSearchResponseDTO,
    CollectStatusDTO, CreateDirectDownloadsRequest, CreateDirectDownloadsResponse,
    CreateDownloadRequest, DownloadStateDto, DownloadTaskDTO, ResolveDownloadRequest,
    ResolveDownloadResponse, SkippedDownloadDTO, ProbeRequest, ProbeResultDTO, COLLECT_PATH,
    COLLECT_PROBE_PATH, COLLECT_RESOLVE_PATH, COLLECT_SEARCH_PATH, COLLECT_TASK_BY_ID_PATH,
    COLLECT_TASK_CANCEL_PATH, COLLECT_TASK_PAUSE_PATH, COLLECT_TASK_RESUME_PATH, COLLECT_TASKS_PATH,
    DOWNLOADS_PATH,
};
use model_runtime::{ProgressLine, Provider, Quality, SearchHit, ToolId, ToolManager};
use serde::Deserialize;
use tokio::sync::Semaphore;

use crate::{db::Db, error::ApiError, utils::now_rfc3339, AppState};

use super::{scanner, subtitle};

/// 同时下载的上限。下载是长任务且吃带宽，超过就排队。
/// 迭代 30：aria2 多任务并发默认 8（与文档一致）；yt-dlp 共用同一闸门。
pub const MAX_CONCURRENT: usize = 8;
/// 列表默认返回多少条。
const LIST_LIMIT: i64 = 200;
/// 搜索结果缓存时长。同一关键词反复搜不该反复打上游。
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(300);
/// 链接解析缓存时长（迭代 23 / D-079）：用户会反复点「解析」比较格式，5 分钟内不必再打上游。
const PROBE_CACHE_TTL: Duration = Duration::from_secs(300);
/// 解析缓存最多留几条。结果带格式列表，攒多了白占内存。
const PROBE_CACHE_MAX: usize = 32;
/// 进度落库节流间隔（D-061 第 5 条）。
const PROGRESS_FLUSH_INTERVAL: Duration = Duration::from_secs(2);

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
    dto: ProbeResultDTO,
}

#[derive(Debug, Default)]
struct Inner {
    live: HashMap<String, Live>,
    control: HashMap<String, Arc<TaskControl>>,
    cache: HashMap<String, CacheEntry>,
    /// 链接解析结果，key 是规范化后的 URL。
    probe_cache: HashMap<String, ProbeCacheEntry>,
    /// 任务级 Referer（防盗链）；不落库，进程内有效。
    referers: HashMap<String, String>,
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
    sem: Arc<Semaphore>,
    /// 当前生效的并发上限与欠账。由 `collect.max_concurrent` 设置热更新，不重启服务。
    gate: Mutex<GateBook>,
    inner: Mutex<Inner>,
}

impl CollectService {
    pub fn new(
        global: Db,
        tools: Arc<ToolManager>,
        registry: Arc<crate::LibraryRegistry>,
    ) -> Arc<Self> {
        Arc::new(Self {
            global,
            tools,
            registry,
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
    pub fn subtitle_staging_dir_for(
        &self,
        lib: &crate::LibraryContext,
        task_id: &str,
    ) -> PathBuf {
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
            // 上次进程崩溃残留的字幕暂存目录：每个已打开库清一次
            for lib in svc.registry.all() {
                remove_dir_quiet(&lib.config.subtitles_dir().join("tmp")).await;
            }
            // 恢复出来的 paused 不进队列，等用户点继续；但队列里可能还有 queued
            svc.pump();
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
            guard
                .control
                .values()
                .filter_map(|c| c.pid())
                .collect()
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

    pub fn remember_referer(&self, task_id: &str, referer: Option<&str>) {
        let Some(referer) = referer.map(str::trim).filter(|v| !v.is_empty()) else {
            return;
        };
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        guard.referers.insert(task_id.to_string(), referer.to_string());
    }

    pub fn referer_of(&self, task_id: &str) -> Option<String> {
        let guard = self.inner.lock().expect("collect inner poisoned");
        guard.referers.get(task_id).cloned()
    }

    pub fn drop_control(&self, task_id: &str) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        guard.control.remove(task_id);
        guard.live.remove(task_id);
        guard.dirty.remove(task_id);
        guard.referers.remove(task_id);
    }

    // ---------------- 进度 ----------------

    /// 继续下载时用 DB 里的进度给内存打底。
    ///
    /// 不seed 的话，`resume` 之后内存进度从 0 重新算，界面会先掉回 0 再爬——
    /// 明明 `.part` 里已经有 70% 了。
    pub fn seed_live(&self, task_id: &str, progress: f32) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        let live = guard
            .live
            .entry(task_id.to_string())
            .or_default();
        live.high_water = live.high_water.max(progress.clamp(0.0, 0.99));
    }

    /// 吃一行 `--progress-template` 输出。
    pub fn on_progress(&self, task_id: &str, line: &ProgressLine) {
        let mut guard = self.inner.lock().expect("collect inner poisoned");
        let live = guard
            .live
            .entry(task_id.to_string())
            .or_default();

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

        guard.dirty.insert(task_id.to_string());
    }

    /// 把脏任务批量落库。
    pub async fn flush(&self) {
        let updates: Vec<(String, f64, i64, i64)> = {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            if guard.dirty.is_empty() {
                return;
            }
            let ids: Vec<String> = guard.dirty.drain().collect();
            ids.into_iter()
                .filter_map(|id| {
                    guard.live.get(&id).map(|live| {
                        let (done, total) = live.bytes();
                        (
                            id,
                            live.high_water as f64,
                            done as i64,
                            total as i64,
                        )
                    })
                })
                .collect()
        };
        if let Err(error) = task::save_progress(&self.global, updates).await {
            tracing::warn!(error = %format!("{error:#}"), "下载进度落库失败");
        }
    }

    /// 暂停 / 取消前先把当前进度落库，避免界面回退到上次快照。
    async fn flush_one(&self, task_id: &str) {
        let update = {
            let mut guard = self.inner.lock().expect("collect inner poisoned");
            guard.dirty.remove(task_id);
            guard.live.get(task_id).map(|live| {
                let (done, total) = live.bytes();
                (task_id.to_string(), live.high_water as f64, done as i64, total as i64)
            })
        };
        if let Some(update) = update {
            let _ = task::save_progress(&self.global, vec![update]).await;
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

    pub async fn fail(&self, task_id: &str, message: &str) {
        tracing::warn!(task_id, message, "下载任务失败");
        if let Err(error) = task::fail(&self.global, task_id, message).await {
            tracing::warn!(error = %format!("{error:#}"), "写入下载失败状态出错");
        }
        // 失败也清字幕暂存：半截字幕没有用，留着只会攒空目录
        remove_dir_quiet(&self.subtitle_staging_dir(task_id)).await;
        self.drop_control(task_id);
    }

    pub async fn set_state(&self, task_id: &str, state: &str) {
        if let Err(error) = task::set_state(&self.global, task_id, state, false).await {
            tracing::warn!(error = %format!("{error:#}"), "写入下载状态出错");
        }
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
        let settled = scanner::ingest_staged(&lib.db, &self.global, &row.library_id, &lib.config, &path).await;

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
            }
            Err(error) => {
                let message = format!("已下载但入库失败: {error:#}");
                tracing::warn!(task_id, %message, "下载完成但入库失败");
                if let Err(error) = task::fail(&self.global, task_id, &message).await {
                    tracing::warn!(error = %format!("{error:#}"), "写入下载失败状态出错");
                }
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
            match scanner::ingest_staged(&lib.db, &self.global, &row.library_id, &lib.config, path).await {
                Ok(settled) => {
                    ok += 1;
                    if first_asset.is_none() {
                        // 用归位后的路径定位素材，回填来源 / 任务挂第一条。
                        if let Some(asset_id) = find_asset_id_by_path(&lib.db, &settled.file_path).await {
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
            self.fail(task_id, "图集文件全部入库失败").await;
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
                        items: entry.items.iter().map(|hit| map_hit(hit, provider)).collect(),
                        cached: true,
                        elapsed_ms: 0,
                    });
                }
            }
        }

        let ytdlp = self.tools.executable(ToolId::YtDlp).ok_or_else(|| ApiError::ToolNotReady {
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
            guard.cache.retain(|_, entry| entry.at.elapsed() < SEARCH_CACHE_TTL);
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

    /// 链接解析（迭代 23 / D-079）。
    ///
    /// 顺序有讲究：**先判图片**再跑 yt-dlp。图床让 yt-dlp 解析经常直接失败，
    /// 而且用户要的只是一次同步导入，没必要等几秒。
    pub async fn probe(&self, request: ProbeRequest) -> Result<ProbeResultDTO, ApiError> {
        let started = Instant::now();
        // probe 会让 yt-dlp 访问用户手输的任意地址，风险与 import 同级，走同一套私网拒绝。
        let target = crate::assets::import::ensure_public_url(&request.url).await?;
        let url = target.to_string();

        if let Some(hit) = self.cached_probe(&url) {
            return Ok(hit);
        }

        if probe::looks_like_image(&url) {
            let dto = probe::image_dto(&url, started.elapsed().as_millis() as u64);
            self.store_probe(url, dto.clone());
            return Ok(dto);
        }

        let ytdlp = self.tools.executable(ToolId::YtDlp).ok_or_else(|| ApiError::ToolNotReady {
            tool: "yt-dlp".to_string(),
            hint: "去 设置 → 外部工具 下载安装".to_string(),
        })?;

        let info = probe::run(&ytdlp, &url, &probe_headers(&request))
            .await
            .map_err(ApiError::UpstreamUnavailable)?;
        let dto = probe::to_dto(info, &url, started.elapsed().as_millis() as u64, false);
        self.store_probe(url, dto.clone());
        Ok(dto)
    }

    fn cached_probe(&self, url: &str) -> Option<ProbeResultDTO> {
        let guard = self.inner.lock().ok()?;
        let entry = guard.probe_cache.get(url)?;
        if entry.at.elapsed() >= PROBE_CACHE_TTL {
            return None;
        }
        Some(ProbeResultDTO {
            cached: true,
            elapsed_ms: 0,
            ..entry.dto.clone()
        })
    }

    fn store_probe(&self, url: String, dto: ProbeResultDTO) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        // 顺手清过期的；满了就整表清空（解析结果只用于「刚点过的那几个链接」）。
        guard.probe_cache.retain(|_, entry| entry.at.elapsed() < PROBE_CACHE_TTL);
        if guard.probe_cache.len() >= PROBE_CACHE_MAX {
            guard.probe_cache.clear();
        }
        guard.probe_cache.insert(
            url,
            ProbeCacheEntry {
                at: Instant::now(),
                dto,
            },
        );
    }

    pub async fn create(&self, request: CreateDownloadRequest) -> Result<DownloadTaskDTO, ApiError> {
        let library_id = self
            .resolve_target_library_id(request.library_id.as_deref())
            .await?;
        let quality = CollectQuality::parse_loose(request.quality.as_deref());

        // 直链优先；没直链就用 video_id + provider 拼站点 URL
        let (url, provider, video_id) = if let Some(raw) = request
            .url
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            let url = model_runtime::validate_url(raw).map_err(ApiError::InvalidRequest)?;
            let provider = infer_provider(&url);
            (url, provider, None)
        } else if let Some(raw_id) = request
            .video_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            if raw_id.starts_with('-') || raw_id.chars().any(|c| c.is_whitespace()) {
                return Err(ApiError::InvalidRequest("视频 id 非法".to_string()));
            }
            let provider = CollectProvider::parse_loose(request.provider.as_deref());
            let url = match provider {
                CollectProvider::Bilibili => format!("https://www.bilibili.com/video/{raw_id}"),
                CollectProvider::Youtube => format!("https://www.youtube.com/watch?v={raw_id}"),
            };
            (url, Some(provider), Some(raw_id.to_string()))
        } else {
            return Err(ApiError::InvalidRequest(
                "需要 url 或 video_id 之一".to_string(),
            ));
        };

        // 去掉追踪参数，避免同一 BV 因 trackid 不同反复入队。
        let url = canonicalize_collect_url(&url);

        // 同 URL 已有进行中任务：直接复用，禁止并发第二份 yt-dlp（Windows 上易 Errno 22）。
        if let Some(existing) = task::find_active_by_url(&self.global, &library_id, &url)
            .await
            .map_err(ApiError::Internal)?
        {
            tracing::info!(
                task_id = %existing.id,
                %url,
                "复用进行中的同 URL 下载任务"
            );
            return Ok(self.to_dto(existing));
        }

        let engine = self
            .resolve_engine(
                request.engine.as_deref(),
                &url,
                request.hint.as_deref(),
                request.format_id.as_deref(),
            )
            .await?;

        // 图集整集：format_id 存 count:N 供进度分母；单图应走 aria2（前端直接传图片 URL）。
        let format_id = if engine == task::ENGINE_GALLERYDL {
            let raw = request
                .format_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            Some(match raw {
                Some(value) if value.starts_with("count:") => value.to_string(),
                _ => "count:0".to_string(),
            })
        } else if engine == task::ENGINE_ARIA2 || engine == task::ENGINE_HTTP {
            None
        } else {
            // probe 给的选择器（可能形如 `137+ba`）。它会被拼进 `yt-dlp -f`，必须先洗。
            request
                .format_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(model_runtime::validate_format_id)
                .transpose()
                .map_err(ApiError::InvalidRequest)?
        };

        // 工具不在就当场拒，别让用户等一个必然失败的任务
        match engine {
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
            _ => {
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
            }
        }

        let id = uuid::Uuid::now_v7().to_string();
        self.remember_referer(&id, request.referer.as_deref());
        let row = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                source: if request.url.is_some() { "url" } else { "search" }.to_string(),
                provider: provider.map(|value| value.as_str().to_string()),
                video_id,
                url,
                title: request.title.filter(|value| !value.trim().is_empty()),
                uploader: request.uploader.filter(|value| !value.trim().is_empty()),
                duration_ms: request.duration_ms,
                thumbnail_url: request.thumbnail_url.filter(|value| !value.trim().is_empty()),
                quality: quality.as_str().to_string(),
                format_id,
                engine: engine.to_string(),
            },
        )
        .await
        .map_err(ApiError::Internal)?;

        Ok(self.to_dto(row))
    }

    /// 显式引擎，或 `auto`/缺省时按 `download` crate 分流。
    async fn resolve_engine(
        &self,
        raw: Option<&str>,
        url: &str,
        hint: Option<&str>,
        format_id: Option<&str>,
    ) -> Result<&'static str, ApiError> {
        match raw.map(str::trim).filter(|v| !v.is_empty()) {
            Some("aria2") => Ok(task::ENGINE_ARIA2),
            Some("http") => Ok(task::ENGINE_HTTP),
            Some("gallerydl") | Some("gallery") => Ok(task::ENGINE_GALLERYDL),
            Some("ytdlp") => Ok(task::ENGINE_YTDLP),
            Some("auto") | None => self.auto_engine(url, hint, format_id).await,
            Some(other) => Err(ApiError::InvalidRequest(format!("未知下载引擎: {other}"))),
        }
    }

    async fn auto_engine(
        &self,
        url: &str,
        hint: Option<&str>,
        format_id: Option<&str>,
    ) -> Result<&'static str, ApiError> {
        // 带 yt-dlp 格式选择器 → 页面链下载
        if format_id
            .map(str::trim)
            .filter(|v| !v.is_empty() && !v.starts_with("count:"))
            .is_some()
        {
            return Ok(task::ENGINE_YTDLP);
        }

        let kind = download::classify(url, hint);
        let aria2_ready = self.tools.executable(ToolId::Aria2).is_some();
        let content_length = match kind {
            download::SourceKind::DirectFile | download::SourceKind::Image => {
                aria2_runner::probe_content_length(url).await
            }
            _ => None,
        };
        let cfg = download::DownloadConfig::default();
        match download::choose_engine(kind, content_length, aria2_ready, &cfg) {
            Ok(download::Engine::Http) => Ok(task::ENGINE_HTTP),
            Ok(download::Engine::Aria2 | download::Engine::Aria2Torrent | download::Engine::Aria2Magnet) => {
                Ok(task::ENGINE_ARIA2)
            }
            Ok(download::Engine::YtDlp) => Ok(task::ENGINE_YTDLP),
            Ok(download::Engine::GalleryDl) => Ok(task::ENGINE_GALLERYDL),
            Err(err) => Err(ApiError::InvalidRequest(err.to_string())),
        }
    }

    /// 批量 HTTP(S) 直链 → aria2 任务（迭代 30）。上限 20。
    pub async fn create_direct_downloads(
        &self,
        request: CreateDirectDownloadsRequest,
    ) -> Result<CreateDirectDownloadsResponse, ApiError> {
        let library_id = self
            .resolve_target_library_id(request.library_id.as_deref())
            .await?;
        if self.tools.executable(ToolId::Aria2).is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "aria2-next".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            });
        }

        let mut urls = Vec::new();
        for raw in &request.urls {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            urls.push(trimmed.to_string());
        }
        if urls.is_empty() {
            return Err(ApiError::InvalidRequest("需要至少一条 URL".to_string()));
        }
        if urls.len() > 20 {
            return Err(ApiError::InvalidRequest("一次最多 20 条链接".to_string()));
        }

        let mut tasks = Vec::new();
        let mut skipped = Vec::new();
        for raw in urls {
            match self.enqueue_aria2(&library_id, &raw, None).await {
                Ok(EnqueueOutcome::Created(dto)) => tasks.push(dto),
                Ok(EnqueueOutcome::Skipped {
                    url,
                    reason,
                    asset_id,
                    task_id,
                }) => skipped.push(SkippedDownloadDTO {
                    url,
                    reason,
                    asset_id,
                    task_id,
                }),
                Err(error) => {
                    skipped.push(SkippedDownloadDTO {
                        url: raw,
                        reason: error.to_string(),
                        asset_id: None,
                        task_id: None,
                    });
                }
            }
        }

        Ok(CreateDirectDownloadsResponse { tasks, skipped })
    }

    /// 采集页「解析」：直链 → 直接 aria2；站点页 / 图集 → 只返回结果，等用户选择再下。
    pub async fn resolve_and_start(
        &self,
        request: ResolveDownloadRequest,
    ) -> Result<ResolveDownloadResponse, ApiError> {
        let library_id = self
            .resolve_target_library_id(request.library_id.as_deref())
            .await?;
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ApiError::InvalidRequest("先粘贴链接".to_string()));
        }

        let target = crate::assets::import::ensure_public_url(raw).await?;
        let url = target.to_string();

        if probe::looks_like_direct_file(&url) {
            match self.enqueue_aria2(&library_id, &url, None).await? {
                EnqueueOutcome::Created(dto) => {
                    return Ok(ResolveDownloadResponse {
                        status: "started".to_string(),
                        message: Some("已按直链加入下载队列".to_string()),
                        engine: Some(task::ENGINE_ARIA2.to_string()),
                        tasks: vec![dto],
                        asset_id: None,
                        probe: None,
                    });
                }
                EnqueueOutcome::Skipped {
                    reason,
                    asset_id,
                    task_id,
                    ..
                } => {
                    let tasks = if let Some(id) = task_id {
                        self.fetch(&id)
                            .await
                            .ok()
                            .map(|row| vec![self.to_dto(row)])
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    };
                    return Ok(ResolveDownloadResponse {
                        status: "skipped".to_string(),
                        message: Some(reason),
                        engine: Some(task::ENGINE_ARIA2.to_string()),
                        tasks,
                        asset_id,
                        probe: None,
                    });
                }
            }
        }

        // 1) 先试 yt-dlp（视频/音频页）
        let ytdlp_err = if self.tools.executable(ToolId::YtDlp).is_some() {
            match self
                .probe(ProbeRequest {
                    url: url.clone(),
                    ..ProbeRequest::default()
                })
                .await
            {
                Ok(probed)
                    if probed.kind == hdm_api_contract::ProbeKind::Image
                        || probe::looks_like_image(&url) =>
                {
                    // 单图结果仍按直链走 aria2（无需再选格式）
                    match self.enqueue_aria2(&library_id, &url, Some(probed.title.clone())).await? {
                        EnqueueOutcome::Created(dto) => {
                            return Ok(ResolveDownloadResponse {
                                status: "started".to_string(),
                                message: Some("已按图片直链加入下载队列".to_string()),
                                engine: Some(task::ENGINE_ARIA2.to_string()),
                                tasks: vec![dto],
                                asset_id: None,
                                probe: None,
                            });
                        }
                        EnqueueOutcome::Skipped {
                            reason, asset_id, ..
                        } => {
                            return Ok(ResolveDownloadResponse {
                                status: "skipped".to_string(),
                                message: Some(reason),
                                engine: Some(task::ENGINE_ARIA2.to_string()),
                                tasks: Vec::new(),
                                asset_id,
                                probe: None,
                            });
                        }
                    }
                }
                Ok(probed) if !probed.formats.is_empty() => {
                    return Ok(ResolveDownloadResponse {
                        status: "ready".to_string(),
                        message: Some(format!(
                            "解析到「{}」，请选择格式后下载",
                            probed.title
                        )),
                        engine: Some(task::ENGINE_YTDLP.to_string()),
                        tasks: Vec::new(),
                        asset_id: None,
                        probe: Some(probed),
                    });
                }
                Ok(_) => Some("yt-dlp 没有可用格式".to_string()),
                Err(ApiError::UpstreamUnavailable(message)) => Some(message),
                Err(other) => return Err(other),
            }
        } else {
            Some("未安装 yt-dlp".to_string())
        };

        // 2) yt-dlp 不行再试 gallery-dl（图集 / 漫画站）
        if let Some(exe) = self.tools.executable(ToolId::GalleryDl) {
            match gallery::probe(&exe, &url).await {
                Ok(probed) => {
                    return Ok(ResolveDownloadResponse {
                        status: "ready".to_string(),
                        message: Some(format!(
                            "解析到图集「{}」（{} 项），请选择后下载",
                            probed.title, probed.entry_count
                        )),
                        engine: Some(task::ENGINE_GALLERYDL.to_string()),
                        tasks: Vec::new(),
                        asset_id: None,
                        probe: Some(probed),
                    });
                }
                Err(gallery_err) => {
                    let detail = ytdlp_err
                        .map(|yt| format!("yt-dlp: {yt}；gallery-dl: {gallery_err}"))
                        .unwrap_or(gallery_err);
                    return Err(ApiError::UpstreamUnavailable(detail));
                }
            }
        }

        Err(ApiError::UpstreamUnavailable(ytdlp_err.unwrap_or_else(|| {
            "无法解析此链接：请安装 yt-dlp 或 gallery-dl 后重试".to_string()
        })))
    }

    async fn enqueue_aria2(
        &self,
        library_id: &str,
        raw_url: &str,
        title: Option<String>,
    ) -> Result<EnqueueOutcome, ApiError> {
        if self.tools.executable(ToolId::Aria2).is_none() {
            return Err(ApiError::ToolNotReady {
                tool: "aria2-next".to_string(),
                hint: "去 设置 → 外部工具 下载安装".to_string(),
            });
        }

        let target = crate::assets::import::ensure_public_url(raw_url).await?;
        let url = target.to_string();

        if let Some(asset_id) = find_asset_id_by_source_url(&self.global, &url).await {
            return Ok(EnqueueOutcome::Skipped {
                url: url.clone(),
                reason: "素材库已有相同来源，已跳过".to_string(),
                asset_id: Some(asset_id),
                task_id: None,
            });
        }

        if let Some(existing) = task::find_active_by_url(&self.global, library_id, &url)
            .await
            .map_err(ApiError::Internal)?
        {
            return Ok(EnqueueOutcome::Skipped {
                url: url.clone(),
                reason: "已有进行中的相同下载任务".to_string(),
                asset_id: existing.asset_id.clone(),
                task_id: Some(existing.id),
            });
        }

        let id = uuid::Uuid::now_v7().to_string();
        let title = title
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                url.split(['?', '#'])
                    .next()
                    .and_then(|path| path.rsplit('/').next())
                    .filter(|segment| !segment.is_empty())
                    .map(str::to_string)
            });

        let row = task::insert(
            &self.global,
            task::NewTask {
                id,
                library_id: library_id.to_string(),
                source: "url".to_string(),
                provider: None,
                video_id: None,
                url,
                title,
                uploader: None,
                duration_ms: None,
                thumbnail_url: None,
                quality: "best".to_string(),
                format_id: None,
                engine: task::ENGINE_ARIA2.to_string(),
            },
        )
        .await
        .map_err(ApiError::Internal)?;

        Ok(EnqueueOutcome::Created(self.to_dto(row)))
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
                (live.high_water, done, total, live.speed_bps)
            })
        };

        let (progress, done, total, speed) = match live {
            // 刚 resume 还没收到第一行进度：进度条用内存的高水位，
            // 字节数先用 DB 里的值，避免出现「70% + 0 B / 0 B」这种自相矛盾
            Some((progress, 0, 0, speed)) => (
                progress,
                row.bytes_downloaded.max(0) as u64,
                row.bytes_total.max(0) as u64,
                speed,
            ),
            Some((progress, done, total, speed)) => (progress, done, total, speed),
            None => (
                row.progress as f32,
                row.bytes_downloaded.max(0) as u64,
                row.bytes_total.max(0) as u64,
                None,
            ),
        };

        let state = parse_state(&row.state);
        // 剩余时间只在真正下载且有总量时给，避免出现「还剩 0 秒」这种假信息
        let eta_seconds = match (speed, total, done) {
            (Some(speed), total, done) if speed > 0 && total > done && state == DownloadStateDto::Downloading => {
                Some((total - done) / speed)
            }
            _ => None,
        };

        DownloadTaskDTO {
            id: row.id,
            library_id: row.library_id,
            source: row.source,
            provider: row.provider,
            video_id: row.video_id,
            url: row.url,
            title: row.title,
            uploader: row.uploader,
            duration_ms: row.duration_ms,
            thumbnail_url: row.thumbnail_url,
            quality: row.quality,
            engine: if row.engine.trim().is_empty() {
                task::ENGINE_YTDLP.to_string()
            } else {
                row.engine
            },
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
        control.pause.store(true, Ordering::SeqCst);
        if let Some(pid) = control.pid() {
            kill_tree(pid);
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
            _ => {
                if self.tools.executable(ToolId::YtDlp).is_none() {
                    return Err(ApiError::ToolNotReady {
                        tool: "yt-dlp".to_string(),
                        hint: "去 设置 → 外部工具 下载安装".to_string(),
                    });
                }
            }
        }
        let requeued = task::requeue(&self.global, id)
            .await
            .map_err(ApiError::Internal)?;
        if !requeued {
            return Err(ApiError::DownloadTaskState(
                "状态已变化，请刷新后重试".to_string(),
            ));
        }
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
        self.drop_control(id);
        Ok(())
    }

    pub async fn remove(&self, id: &str) -> Result<(), ApiError> {
        let row = self.fetch(id).await?;
        let removed = task::remove(&self.global, id).await.map_err(ApiError::Internal)?;
        if !removed {
            return Err(ApiError::DownloadTaskState(
                "正在下载的任务不能删除，请先取消".to_string(),
            ));
        }
        self.cleanup_partials(&row).await;
        self.drop_control(id);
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

enum EnqueueOutcome {
    Created(DownloadTaskDTO),
    Skipped {
        url: String,
        reason: String,
        asset_id: Option<String>,
        task_id: Option<String>,
    },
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

/// 按来源 URL 判重（迭代 30）：命中则不再发下载请求。
async fn find_asset_id_by_source_url(db: &Db, source_url: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>(
        "SELECT id FROM assets WHERE source_url = ? AND deleted_at IS NULL LIMIT 1",
    )
    .bind(source_url)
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
        .route(COLLECT_RESOLVE_PATH, post(do_resolve))
        .route(COLLECT_TASKS_PATH, get(list_tasks).post(create_task))
        .route(COLLECT_TASK_BY_ID_PATH, delete(remove_task))
        .route(COLLECT_TASK_PAUSE_PATH, post(pause_task))
        .route(COLLECT_TASK_RESUME_PATH, post(resume_task))
        .route(COLLECT_TASK_CANCEL_PATH, post(cancel_task))
        .route(DOWNLOADS_PATH, post(create_downloads))
}

async fn get_status(State(state): State<AppState>) -> Json<CollectStatusDTO> {
    Json(state.collect.status().await)
}

async fn do_search(
    State(state): State<AppState>,
    payload: Result<Query<SearchQuery>, QueryRejection>,
) -> Result<Json<CollectSearchResponseDTO>, ApiError> {
    let Query(query) = payload.map_err(|rejection| {
        ApiError::InvalidRequest(rejection.body_text())
    })?;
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

/// `POST /api/collect/probe`：解析用户粘贴的链接（迭代 23 / D-079）。
async fn do_probe(
    State(state): State<AppState>,
    payload: Result<Json<ProbeRequest>, JsonRejection>,
) -> Result<Json<ProbeResultDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    if request.url.trim().is_empty() {
        return Err(ApiError::InvalidRequest("缺少链接 url".to_string()));
    }
    Ok(Json(state.collect.probe(request).await?))
}

/// `POST /api/collect/resolve`：解析并开始下载（采集页「下载」Tab，迭代 30）。
async fn do_resolve(
    State(state): State<AppState>,
    payload: Result<Json<ResolveDownloadRequest>, JsonRejection>,
) -> Result<Json<ResolveDownloadResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let response = state.collect.resolve_and_start(request).await?;
    state.collect.pump();
    Ok(Json(response))
}

/// `POST /api/downloads`：批量直链下载（迭代 30）。
async fn create_downloads(
    State(state): State<AppState>,
    payload: Result<Json<CreateDirectDownloadsRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<CreateDirectDownloadsResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let response = state.collect.create_direct_downloads(request).await?;
    state.collect.pump();
    Ok((StatusCode::CREATED, Json(response)))
}

/// 原站请求头透传给 yt-dlp。值必须先洗：它会被拼进 `--add-header`，
/// CR/LF 就是参数注入；超长值多半是垃圾数据，直接丢。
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
    payload: Result<Json<CreateDownloadRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<DownloadTaskDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let task = state.collect.create(request).await?;
    // 新任务进队列后立刻尝试起跑（`create` 是纯 DB 操作，不持有 Arc）
    state.collect.pump();
    Ok((StatusCode::CREATED, Json(task)))
}

async fn pause_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.collect.pause(&id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn resume_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.collect.resume(&id).await?;
    state.collect.pump();
    Ok(StatusCode::NO_CONTENT)
}

async fn cancel_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.collect.cancel(&id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.collect.remove(&id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// 供 runner 使用：避免它去重复实现质量解析
pub(crate) fn quality_of(row: &task::TaskRow) -> Quality {
    to_quality(&row.quality)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path as StdPath;

    async fn service(dir: &StdPath) -> Arc<CollectService> {
        // 采集任务在全局库，目录/库身份由 registry 解析。
        let app_dir = dir.join("app");
        let lib_root = dir.join("lib");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::create_dir_all(&lib_root).unwrap();
        let global = Db::connect_global(&app_dir.join("mediaforge.db")).await.unwrap();
        let meta = crate::library::ensure_meta(&lib_root, Some("test")).unwrap();
        let root = crate::utils::path::normalize_for_db(&lib_root);
        crate::library::register(&global, &meta, &root).await.unwrap();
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
            events,
        ));
        registry.open(&lib_root, Some("test")).await.unwrap();
        // 请求不带 library_id 时会回落到默认库；不设这里 create / status 一律 LibraryNotFound。
        registry.set_default_library(&meta.id).await.unwrap();
        CollectService::new(global, tools, registry)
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
            source: "url".into(),
            provider: Some("bilibili".into()),
            video_id: Some("BV1xx".into()),
            url: url.into(),
            title: Some("t".into()),
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            quality: "best".into(),
            format_id: None,
            engine: task::ENGINE_YTDLP.into(),
        }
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
            .create(CreateDownloadRequest {
                url: Some("--exec=calc".into()),
                ..Default::default()
            })
            .await
            .expect_err("必须拒绝看起来像选项的 URL");
        assert!(matches!(error, ApiError::InvalidRequest(_)));

        let error = svc
            .create(CreateDownloadRequest::default())
            .await
            .expect_err("url 与 video_id 都没有时要报错");
        assert!(matches!(error, ApiError::InvalidRequest(_)));
    }

    #[tokio::test]
    async fn create_without_ytdlp_is_conflict_not_a_doomed_task() {
        let dir = tempfile::tempdir().unwrap();
        let svc = service(dir.path()).await;

        let error = svc
            .create(CreateDownloadRequest {
                url: Some("https://www.bilibili.com/video/BV1xx".into()),
                ..Default::default()
            })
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
        std::fs::write(tool_dir.join("yt-dlp.exe"), b"stub").unwrap();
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

        let first = task::insert(svc.db(), new_task(&svc, "https://x/1")).await.unwrap();
        let second = task::insert(svc.db(), new_task(&svc, "https://x/2")).await.unwrap();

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

        let row = task::insert(svc.db(), new_task(&svc, "https://x/1")).await.unwrap();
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

        let row = task::insert(svc.db(), new_task(&svc, "https://x/1")).await.unwrap();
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
    fn dto_maps_state_and_eta() {        let row = task::TaskRow {
            id: "id".into(),
            library_id: "test-lib".into(),
            source: "url".into(),
            provider: Some("bilibili".into()),
            video_id: None,
            url: "https://x".into(),
            title: None,
            uploader: None,
            duration_ms: None,
            thumbnail_url: None,
            quality: "best".into(),
            format_id: None,
            engine: task::ENGINE_YTDLP.into(),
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
            let permit = Arc::clone(&svc.sem).try_acquire_owned().expect("应有可用许可");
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
}
