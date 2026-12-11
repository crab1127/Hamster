//! 目录扫描：遍历 → 过滤 → 去重入库 → 入队缩略图/完整哈希。
//!
//! 去重顺序是**路径优先，再 fast_hash**：
//! 1. 同一路径已存在：内容变了就更新元数据、清空 `full_hash`、删旧缩略图并重新入队；
//! 2. 路径没出现过、但 fast_hash 命中别的记录：原路径还在就是副本（不新增、不改路径），
//!    原路径已经没了才视为移动/重命名；
//! 3. 都没有：插入新记录并入队。
//!
//! 唯一索引冲突一律按“已被别人处理”消化掉，让整次扫描继续。

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use hdm_api_contract::{ScanRequest, ScanState, ScanStatusResponse};
use sqlx::SqlitePool;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

use crate::{
    db::Db,
    error::ApiError,
    utils::{self, path as path_utils},
};

use super::{
    analysis::{JOB_COLOR, JOB_HASH_FULL, JOB_THUMBNAIL},
    color,
    embed::{self, JOB_EMBED},
    events::{ScanDonePayload, ScanProgressPayload, SseEvent},
    hash,
    scan_filter::{CompiledFilter, ScanFilter},
    search, thumbnail,
};

/// 单文件上限 4GB：超过直接跳过并告警，不中断整次扫描。
pub const MAX_FILE_SIZE: u64 = 4 * 1024 * 1024 * 1024;

/// 每处理多少个文件推一次进度（时间阈值在循环里另外判断）。
const PROGRESS_STEP: usize = 100;
/// 最短进度推送间隔，避免 10k 文件把 SSE 刷爆。
const PROGRESS_INTERVAL: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessOutcome {
    Inserted,
    Updated,
    /// 命中已存在记录并做了合并（软删当前 + 迁移项目引用）。
    Merged,
    /// 内容相同、原路径还在：同一个文件的副本，不新增记录也不改路径。
    Duplicate,
    Unchanged,
    Skipped,
}

struct FileFacts {
    file_path: String,
    file_name: String,
    extension: Option<String>,
    mime_type: Option<String>,
    file_size: i64,
    fast_hash: String,
    now: String,
}

/// 单次扫描的内存状态。计数用原子量，状态用短临界区 Mutex。
pub struct ScanEntry {
    /// 任务中心展示用：`D:\photos` 或 `D:\a 等 3 个路径`。
    label: String,
    started_at: String,
    finished_at: Mutex<Option<String>>,
    pub total: AtomicU64,
    pub scanned: AtomicU64,
    pub inserted: AtomicU64,
    pub updated: AtomicU64,
    pub duplicates: AtomicU64,
    pub skipped: AtomicU64,
    /// 被过滤规则（用户规则或内置规则）挡掉的文件数，与 `skipped` 分开计。
    ///
    /// 分开的理由是给用户可操作的反馈：`skipped` 是「我们判不了/太大/无扩展名」，
    /// `filtered` 是「你的规则拦的」，后者能直接去设置页改。
    pub filtered: AtomicU64,
    pub failed: AtomicU64,
    state: Mutex<ScanState>,
    error: Mutex<Option<String>>,
    cancel: CancellationToken,
}

impl ScanEntry {
    fn new(label: String) -> Self {
        Self {
            label,
            started_at: utils::now_rfc3339(),
            finished_at: Mutex::new(None),
            total: AtomicU64::new(0),
            scanned: AtomicU64::new(0),
            inserted: AtomicU64::new(0),
            updated: AtomicU64::new(0),
            duplicates: AtomicU64::new(0),
            skipped: AtomicU64::new(0),
            filtered: AtomicU64::new(0),
            failed: AtomicU64::new(0),
            state: Mutex::new(ScanState::Running),
            error: Mutex::new(None),
            cancel: CancellationToken::new(),
        }
    }

    pub fn state(&self) -> ScanState {
        *self.state.lock().expect("扫描状态锁被污染")
    }

    fn set_state(&self, state: ScanState) {
        *self.state.lock().expect("扫描状态锁被污染") = state;
        if !matches!(state, ScanState::Running) {
            let mut finished = self.finished_at.lock().expect("扫描结束时间锁被污染");
            if finished.is_none() {
                *finished = Some(utils::now_rfc3339());
            }
        }
    }

    fn set_error(&self, message: String) {
        *self.error.lock().expect("扫描错误锁被污染") = Some(message);
    }

    pub fn request_cancel(&self) {
        self.cancel.cancel();
    }

    fn snapshot(&self, scan_id: &str) -> ScanStatusResponse {
        ScanStatusResponse {
            scan_id: scan_id.to_string(),
            scanned: self.scanned.load(Ordering::Relaxed),
            total: self.total.load(Ordering::Relaxed),
            inserted: self.inserted.load(Ordering::Relaxed),
            skipped: self.skipped.load(Ordering::Relaxed),
            filtered: self.filtered.load(Ordering::Relaxed),
            state: self.state(),
            error: self.error.lock().expect("扫描错误锁被污染").clone(),
        }
    }

    /// 任务中心用：比 `snapshot` 多带 label / 插入数 / 开始时间。
    fn task_snapshot(&self, scan_id: &str) -> ScanTaskSnapshot {
        ScanTaskSnapshot {
            scan_id: scan_id.to_string(),
            label: self.label.clone(),
            state: self.state(),
            scanned: self.scanned.load(Ordering::Relaxed),
            total: self.total.load(Ordering::Relaxed),
            inserted: self.inserted.load(Ordering::Relaxed),
            error: self.error.lock().expect("扫描错误锁被污染").clone(),
            started_at: self.started_at.clone(),
        }
    }
}

/// 任务中心用的扫描快照（只读）。
#[derive(Debug, Clone)]
pub struct ScanTaskSnapshot {
    pub scan_id: String,
    pub label: String,
    pub state: ScanState,
    pub scanned: u64,
    pub total: u64,
    pub inserted: u64,
    pub error: Option<String>,
    pub started_at: String,
}

/// 终态扫描在内存里最多留这么多条：任务页要能看到刚失败的那次，
/// 但没必要为历史把这张表养大（重启本来就会清空）。
const FINISHED_RETENTION: usize = 8;

/// 进程内的扫描表：状态只活到进程结束，重启后旧 scan_id 一律 404。
#[derive(Clone, Default)]
pub struct ScanRegistry {
    inner: Arc<Mutex<HashMap<String, Arc<ScanEntry>>>>,
}

impl ScanRegistry {
    pub fn snapshot(&self, scan_id: &str) -> Option<ScanStatusResponse> {
        let entry = self.entry(scan_id)?;
        Some(entry.snapshot(scan_id))
    }

    /// 返回 `None` 表示 scan_id 不存在；已结束的扫描重复取消也返回 204（幂等）。
    pub fn cancel(&self, scan_id: &str) -> Option<()> {
        let entry = self.entry(scan_id)?;
        entry.request_cancel();
        Some(())
    }

    fn entry(&self, scan_id: &str) -> Option<Arc<ScanEntry>> {
        self.inner
            .lock()
            .expect("扫描表锁被污染")
            .get(scan_id)
            .cloned()
    }

    /// 列出「还在跑」与「失败待处理」的扫描，给任务中心用。
    ///
    /// `done` / `cancelled` 不返回：任务页只看需要人关注的，已完成的历史
    /// 留在扫描自己的结果提示里。
    pub fn list_active(&self) -> Vec<ScanTaskSnapshot> {
        let entries: Vec<(String, Arc<ScanEntry>)> = {
            let guard = self.inner.lock().expect("扫描表锁被污染");
            guard
                .iter()
                .map(|(id, entry)| (id.clone(), Arc::clone(entry)))
                .collect()
        };

        entries
            .into_iter()
            .map(|(scan_id, entry)| entry.task_snapshot(&scan_id))
            .filter(|snap| matches!(snap.state, ScanState::Running | ScanState::Failed))
            .collect()
    }

    /// 每次新扫描开始时收一遍终态条目，避免这张内存表随扫描次数无限增长。
    fn prune_finished(&self) {
        let mut guard = self.inner.lock().expect("扫描表锁被污染");
        let mut finished: Vec<(String, String)> = guard
            .iter()
            .filter(|(_, entry)| !matches!(entry.state(), ScanState::Running))
            .map(|(id, entry)| (id.clone(), entry.started_at.clone()))
            .collect();

        if finished.len() <= FINISHED_RETENTION {
            return;
        }

        // `started_at` 是 RFC3339 UTC，字典序即时间序；保留最近的若干条。
        finished.sort_by(|a, b| b.1.cmp(&a.1));
        for (id, _) in finished.into_iter().skip(FINISHED_RETENTION) {
            guard.remove(&id);
        }
    }
}

/// 任务中心展示用：单个路径原样，多个路径给「第一个 等 N 个路径」。
fn scan_label(paths: &[String]) -> String {
    match paths.split_first() {
        None => "扫描".to_string(),
        Some((first, [])) => first.clone(),
        Some((first, rest)) => format!("{first} 等 {} 个路径", rest.len() + 1),
    }
}

/// 校验路径 → 建 entry → 后台跑，立即返回 scan_id。
pub fn start_scan(
    registry: &ScanRegistry,
    db: Db,
    events: broadcast::Sender<SseEvent>,
    filter: Arc<ScanFilter>,
    request: &ScanRequest,
) -> Result<String, ApiError> {
    if request.paths.is_empty() {
        return Err(ApiError::InvalidPath("paths 不能为空".to_string()));
    }

    let mut roots = Vec::with_capacity(request.paths.len());
    for raw in &request.paths {
        let path = PathBuf::from(raw);
        if !path.exists() {
            return Err(ApiError::InvalidPath(format!("路径不存在: {raw}")));
        }
        roots.push(path_utils::canonicalize_lossy(&path));
    }

    let scan_id = uuid::Uuid::now_v7().to_string();
    let entry = Arc::new(ScanEntry::new(scan_label(&request.paths)));
    registry.prune_finished();
    registry
        .inner
        .lock()
        .expect("扫描表锁被污染")
        .insert(scan_id.clone(), Arc::clone(&entry));

    let project_id = request.project_id.clone();
    let task_scan_id = scan_id.clone();
    tokio::spawn(async move {
        run_scan(db, events, entry, task_scan_id, roots, filter, project_id).await;
    });

    Ok(scan_id)
}

async fn run_scan(
    db: Db,
    events: broadcast::Sender<SseEvent>,
    entry: Arc<ScanEntry>,
    scan_id: String,
    roots: Vec<PathBuf>,
    filter: Arc<ScanFilter>,
    project_id: Option<String>,
) {
    // 枚举文件可能涉及大量 stat，放 blocking 线程池，别占着 async worker。
    let collect_cancel = entry.cancel.clone();
    // 过滤规则按本次扫描的根编译一次：规则语义是「相对每个根」，
    // 所以必须在拿到 roots 之后才能建匹配器。
    let compiled = filter.compile(&roots);
    let collected =
        tokio::task::spawn_blocking(move || collect_files(&roots, &collect_cancel, &compiled)).await;

    let collected = match collected {
        Ok(collected) => collected,
        Err(error) => {
            entry.set_state(ScanState::Failed);
            entry.set_error(format!("扫描任务异常: {error}"));
            let _ = events.send(SseEvent::ScanDone(done_payload(
                &entry,
                &scan_id,
                ScanState::Failed,
            )));
            return;
        }
    };

    entry
        .skipped
        .fetch_add(collected.skipped, Ordering::Relaxed);
    entry
        .filtered
        .fetch_add(collected.filtered, Ordering::Relaxed);
    entry
        .total
        .store(collected.files.len() as u64, Ordering::Relaxed);
    let _ = events.send(SseEvent::ScanProgress(ScanProgressPayload {
        scan_id: scan_id.clone(),
        scanned: 0,
        total: collected.files.len() as u64,
    }));

    let mut last_push = Instant::now();
    let mut cancelled = false;

    for (index, file) in collected.files.iter().enumerate() {
        if entry.cancel.is_cancelled() {
            cancelled = true;
            break;
        }

        match process_file(&db, file, &project_id).await {
            Ok(ProcessOutcome::Inserted) => {
                entry.inserted.fetch_add(1, Ordering::Relaxed);
            }
            Ok(ProcessOutcome::Updated) => {
                entry.updated.fetch_add(1, Ordering::Relaxed);
            }
            Ok(ProcessOutcome::Merged | ProcessOutcome::Duplicate | ProcessOutcome::Unchanged) => {
                entry.duplicates.fetch_add(1, Ordering::Relaxed);
            }
            Ok(ProcessOutcome::Skipped) => {
                entry.skipped.fetch_add(1, Ordering::Relaxed);
            }
            Err(error) => {
                entry.failed.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(path = %file.display(), %error, "扫描单个文件失败");
            }
        }

        entry.scanned.fetch_add(1, Ordering::Relaxed);

        if index % PROGRESS_STEP == 0 || last_push.elapsed() >= PROGRESS_INTERVAL {
            let _ = events.send(SseEvent::ScanProgress(ScanProgressPayload {
                scan_id: scan_id.clone(),
                scanned: entry.scanned.load(Ordering::Relaxed),
                total: entry.total.load(Ordering::Relaxed),
            }));
            last_push = Instant::now();
        }
    }

    let state = if cancelled {
        ScanState::Cancelled
    } else {
        ScanState::Done
    };
    entry.set_state(state);
    let _ = events.send(SseEvent::ScanDone(done_payload(&entry, &scan_id, state)));
}

fn done_payload(entry: &ScanEntry, scan_id: &str, state: ScanState) -> ScanDonePayload {
    ScanDonePayload {
        scan_id: scan_id.to_string(),
        state,
        scanned: entry.scanned.load(Ordering::Relaxed),
        total: entry.total.load(Ordering::Relaxed),
        inserted: entry.inserted.load(Ordering::Relaxed),
        updated: entry.updated.load(Ordering::Relaxed),
        duplicates: entry.duplicates.load(Ordering::Relaxed),
        skipped: entry.skipped.load(Ordering::Relaxed),
        filtered: entry.filtered.load(Ordering::Relaxed),
        failed: entry.failed.load(Ordering::Relaxed),
    }
}

struct Collected {
    files: Vec<PathBuf>,
    /// 规则挡掉的个数（用户规则 + 内置规则）。
    filtered: u64,
    /// 其余跳过原因：无扩展名、超过 4GB、读取失败。
    skipped: u64,
}

/// 先遍历出完整文件列表：这样 `total` 一开始就是准的，进度条不会跳。
///
/// **准入只由过滤规则决定（default-allow）**：这里不再有扩展名白名单。
/// 扩展名清单降级为能力声明，只影响缩略图/embedding/预览怎么处理，不影响能否入库。
///
/// `filter` 在**目录层就剪枝**，所以 `node_modules/` 这类规则能真正省掉整棵子树的
/// 遍历，而不是逐个文件判定。
fn collect_files(roots: &[PathBuf], cancel: &CancellationToken, filter: &CompiledFilter) -> Collected {
    let mut files = Vec::new();
    let mut filtered = 0u64;
    let mut skipped = 0u64;

    for root in roots {
        if cancel.is_cancelled() {
            break;
        }

        match std::fs::metadata(root) {
            Ok(metadata) if metadata.is_file() => {
                // 单文件入口同样过规则：用户可能直接选了 node_modules 里的文件。
                // 准入只有一套语义，手动选择不是后门。
                if is_builtin_ignored(root) || filter.is_ignored(root, false) {
                    filtered += 1;
                    continue;
                }
                if !is_admissible(root) || metadata.len() > MAX_FILE_SIZE {
                    skipped += 1;
                    continue;
                }
                files.push(root.clone());
                continue;
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(path = %root.display(), %error, "读取扫描根目录失败");
                skipped += 1;
                continue;
            }
        }

        let walker = WalkDir::new(root).follow_links(false).into_iter();
        // 根目录本身不参与忽略判断：用户显式指定 `.hidden` 目录时应该照扫。
        // 目录命中规则时 `filter_entry` 直接跳过整棵子树（不进入）。
        //
        // `Cell` 用来在 `filter_entry` 的闭包里给「被规则挡掉的文件」计数：
        // 闭包是 FnMut 但活得比循环体长，直接借用 `filtered` 会和后面的
        // `filtered +=` 打架。被剪掉的目录不计数（单位是目录，会误导成文件数）。
        let pruned_files = std::cell::Cell::new(0u64);
        let pruned = &pruned_files;
        for entry in walker.filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if is_builtin_ignored(entry.path())
                || filter.is_ignored(entry.path(), entry.file_type().is_dir())
            {
                if entry.file_type().is_file() {
                    pruned.set(pruned.get() + 1);
                }
                return false;
            }
            true
        }) {
            if cancel.is_cancelled() {
                return Collected {
                    files,
                    filtered: filtered + pruned.get(),
                    skipped,
                };
            }

            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    tracing::warn!(path = %root.display(), %error, "遍历目录出错，跳过");
                    skipped += 1;
                    continue;
                }
            };

            if !entry.file_type().is_file() {
                continue;
            }

            let path = entry.path();
            if !is_admissible(path) {
                skipped += 1;
                continue;
            }

            if let Ok(metadata) = entry.metadata() {
                if metadata.len() > MAX_FILE_SIZE {
                    tracing::warn!(path = %path.display(), size = metadata.len(), "文件超过 4GB，跳过");
                    skipped += 1;
                    continue;
                }
            }

            files.push(path.to_path_buf());
        }

        filtered += pruned.get();
    }

    Collected {
        files,
        filtered,
        skipped,
    }
}

/// 扩展名小写化。文件夹监控与扫描共用同一条判断链。
pub(crate) fn extension_of(path: &Path) -> Option<String> {
    path.extension()
        .map(|extension| extension.to_string_lossy().to_ascii_lowercase())
}

/// 准入的最后一道：没有扩展名的文件一律跳过。
///
/// 准入本身只看过滤规则（default-allow），但「无扩展名」表达不出来：
/// gitignore 没法写「这个名字没有扩展名」。这类文件在 Windows 上基本都是
/// 可执行体、临时产物或工具缓存，直接拒掉，比让用户去写规则现实。
pub(crate) fn is_admissible(path: &Path) -> bool {
    extension_of(path).is_some()
}

/// 内置忽略规则：与用户配置无关，始终生效。
///
/// 用户规则见 [`super::scan_filter`]；两者叠加，用户既不能关掉这里，
/// 也不能用 `!` 把这里排除的东西加回来。
pub(crate) fn is_builtin_ignored(path: &Path) -> bool {
    let Some(name) = path.file_name().map(|name| name.to_string_lossy()) else {
        return false;
    };

    if name.starts_with('.') || name.starts_with('~') {
        return true;
    }

    if matches!(
        name.as_ref(),
        "Thumbs.db" | "desktop.ini" | "$RECYCLE.BIN" | "System Volume Information"
    ) {
        return true;
    }

    matches!(
        extension_of(path).as_deref(),
        Some("tmp" | "crdownload" | "partial")
    )
}

/// 处理单个文件。调用方负责并发与计数。
pub async fn process_file(
    db: &Db,
    path: &Path,
    project_id: &Option<String>,
) -> anyhow::Result<ProcessOutcome> {
    let metadata = match tokio::fs::metadata(path).await {
        Ok(metadata) => metadata,
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "读取文件元数据失败，跳过");
            return Ok(ProcessOutcome::Skipped);
        }
    };

    if !metadata.is_file() {
        return Ok(ProcessOutcome::Skipped);
    }
    if metadata.len() > MAX_FILE_SIZE {
        tracing::warn!(path = %path.display(), "文件超过 4GB，跳过");
        return Ok(ProcessOutcome::Skipped);
    }

    let file_path = path_utils::normalize_for_db(path);
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let extension = extension_of(path);
    let mime_type = extension
        .as_deref()
        .and_then(path_utils::guess_mime)
        .map(ToString::to_string);

    // 1. 路径优先：先看这条路径有没有入库。
    let existing: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, fast_hash FROM assets WHERE file_path = ? AND deleted_at IS NULL",
    )
    .bind(&file_path)
    .fetch_optional(db.pool())
    .await?;

    if let Some((asset_id, previous_hash)) = existing {
        let fast_hash = compute_fast_hash(path).await?;

        if previous_hash.as_deref() == Some(fast_hash.as_str()) {
            attach_project(db, &asset_id, project_id).await?;
            return Ok(ProcessOutcome::Unchanged);
        }

        return replace_content(
            db,
            asset_id,
            FileFacts {
                file_path,
                file_name,
                extension,
                mime_type,
                file_size: metadata.len() as i64,
                fast_hash,
                now: utils::now_rfc3339(),
            },
            project_id,
        )
        .await;
    }

    // 2. 路径没出现过，再看 fast_hash 是否命中别的路径。
    let fast_hash = compute_fast_hash(path).await?;
    let same_hash: Option<(String, String)> = sqlx::query_as(
        "SELECT id, file_path FROM assets WHERE fast_hash = ? AND deleted_at IS NULL LIMIT 1",
    )
    .bind(&fast_hash)
    .fetch_optional(db.pool())
    .await?;

    if let Some((existing_id, existing_path)) = same_hash {
        // 原文件还在 → 这是副本（copy），不是移动：不新增记录、也不改原路径。
        // 否则每次扫描都会在两个路径之间来回改写 file_path。
        if Path::new(&existing_path).exists() {
            return Ok(ProcessOutcome::Duplicate);
        }

        let outcome = move_file(
            db,
            &existing_id,
            FileFacts {
                file_path,
                file_name,
                extension,
                mime_type,
                file_size: metadata.len() as i64,
                fast_hash,
                now: utils::now_rfc3339(),
            },
        )
        .await?;

        attach_project(db, &existing_id, project_id).await?;
        return Ok(outcome);
    }

    // 3. 全新文件：插入 + 入队。
    insert_new(
        db,
        FileFacts {
            file_path,
            file_name,
            extension,
            mime_type,
            file_size: metadata.len() as i64,
            fast_hash,
            now: utils::now_rfc3339(),
        },
    )
    .await
}

async fn compute_fast_hash(path: &Path) -> anyhow::Result<String> {
    let owned = path.to_path_buf();
    tokio::task::spawn_blocking(move || hash::fast_hash(&owned))
        .await
        .map_err(|error| anyhow::anyhow!("哈希任务 panic: {error}"))?
}

/// 同路径内容变化：更新元数据、清空 full_hash、删旧缩略图、重新入队。
///
/// 如果新 fast_hash 撞上另一条记录（同内容已经在库里的另一个路径），
/// 把当前记录软删、项目引用迁到已有记录，而不是把唯一索引错误吞掉。
async fn replace_content(
    db: &Db,
    asset_id: String,
    facts: FileFacts,
    project_id: &Option<String>,
) -> anyhow::Result<ProcessOutcome> {
    let project_id = project_id.clone();

    let (outcome, stale_thumbnails) = db
        .write(move |pool| async move {
            let update = sqlx::query(
                "UPDATE assets
                 SET file_name = ?, extension = ?, mime_type = ?, file_size = ?,
                     fast_hash = ?, full_hash = NULL,
                     color_dominant = NULL, color_palette = NULL, updated_at = ?
                 WHERE id = ?",
            )
            .bind(&facts.file_name)
            .bind(&facts.extension)
            .bind(&facts.mime_type)
            .bind(facts.file_size)
            .bind(&facts.fast_hash)
            .bind(&facts.now)
            .bind(&asset_id)
            .execute(&pool)
            .await;

            match update {
                Ok(_) => {
                    let paths = take_thumbnail_paths(&pool, &asset_id).await?;
                    enqueue_default_jobs(&pool, &asset_id, facts.extension.as_deref(), &facts.now)
                        .await?;
                    // 文件名/路径可能变了，FTS 行要跟着重建。
                    search::reindex_asset_in(&pool, &asset_id).await?;
                    Ok((ProcessOutcome::Updated, paths))
                }
                Err(error) if is_unique_violation(&error) => {
                    tracing::warn!(
                        asset_id = %asset_id,
                        "内容更新后与新哈希冲突，按重复素材合并"
                    );
                    let paths = merge_into_existing(
                        &pool,
                        &asset_id,
                        &facts.fast_hash,
                        &facts.now,
                        project_id.as_deref(),
                    )
                    .await?;
                    // 当前记录已软删，FTS 行必须摘掉。
                    search::remove_from_fts_in(&pool, &asset_id).await?;
                    Ok((ProcessOutcome::Merged, paths))
                }
                Err(error) => Err(error.into()),
            }
        })
        .await?;

    remove_files(&stale_thumbnails).await;
    Ok(outcome)
}

/// 同 hash、不同路径：按移动/重命名处理，只改路径相关字段。
async fn move_file(db: &Db, asset_id: &str, facts: FileFacts) -> anyhow::Result<ProcessOutcome> {
    let asset_id = asset_id.to_string();
    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets
             SET file_path = ?, file_name = ?, extension = ?, mime_type = ?, file_size = ?,
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(&facts.file_path)
        .bind(&facts.file_name)
        .bind(&facts.extension)
        .bind(&facts.mime_type)
        .bind(facts.file_size)
        .bind(&facts.now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;
        // 移动/重命名改了 path 与 file_name，索引必须同步。
        search::reindex_asset_in(&pool, &asset_id).await?;
        Ok(ProcessOutcome::Updated)
    })
    .await
}

async fn insert_new(db: &Db, facts: FileFacts) -> anyhow::Result<ProcessOutcome> {
    let id = uuid::Uuid::now_v7().to_string();
    db.write(move |pool| async move {
        let result = sqlx::query(
            "INSERT INTO assets
                 (id, file_path, file_name, extension, mime_type, file_size, fast_hash,
                  usage_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
             ON CONFLICT DO NOTHING",
        )
        .bind(&id)
        .bind(&facts.file_path)
        .bind(&facts.file_name)
        .bind(&facts.extension)
        .bind(&facts.mime_type)
        .bind(facts.file_size)
        .bind(&facts.fast_hash)
        .bind(&facts.now)
        .bind(&facts.now)
        .execute(&pool)
        .await?;

        if result.rows_affected() == 0 {
            // 并发扫描/监控同时入同一文件：让另一边赢，这边当重复处理。
            return Ok(ProcessOutcome::Unchanged);
        }

        enqueue_default_jobs(&pool, &id, facts.extension.as_deref(), &facts.now).await?;
        // 新素材立即可搜：先建索引，再让 async 用主键继续。
        search::reindex_asset_in(&pool, &id).await?;
        Ok(ProcessOutcome::Inserted)
    })
    .await
}

async fn attach_project(
    db: &Db,
    asset_id: &str,
    project_id: &Option<String>,
) -> anyhow::Result<()> {
    let Some(project_id) = project_id.clone() else {
        return Ok(());
    };
    let asset_id = asset_id.to_string();

    db.write(move |pool| async move {
        // 项目表可能有外键约束，先保证项目存在，避免整次扫描因单个项目失败。
        sqlx::query("INSERT OR IGNORE INTO projects (id, name, created_at) VALUES (?, ?, ?)")
            .bind(&project_id)
            .bind(&project_id)
            .bind(utils::now_rfc3339())
            .execute(&pool)
            .await?;
        sqlx::query("INSERT OR IGNORE INTO asset_projects (asset_id, project_id) VALUES (?, ?)")
            .bind(&asset_id)
            .bind(&project_id)
            .execute(&pool)
            .await?;
        Ok(())
    })
    .await
}

/// 入队本轮需要的分析任务。
///
/// `thumbnail` 只给**有缩略图来源**的格式入队（图片/视频/音频 + psd/文档类的占位图）；
/// 准入放开后出现的未知格式（`.sql` 等）不建缩略图，前端用图标兜底。
/// `color` 只对图片入队：视频/音频进队列只会被 worker 立刻跳过，白占调度。
/// `embed` 对图片/视频入队；未启用 CLIP 时任务会 skip，启用后启动回填会补。
async fn enqueue_default_jobs(
    pool: &SqlitePool,
    asset_id: &str,
    extension: Option<&str>,
    now: &str,
) -> Result<(), sqlx::Error> {
    let mut jobs: Vec<(&str, i32)> = vec![(JOB_HASH_FULL, 5)];
    if thumbnail::has_thumbnail_source(extension) {
        jobs.push((JOB_THUMBNAIL, 10));
    }
    if color::is_supported_extension(extension) {
        jobs.push((JOB_COLOR, 3));
    }
    if embed::is_embeddable_extension(extension) {
        jobs.push((JOB_EMBED, embed::EMBED_PRIORITY));
    }

    for (job_type, priority) in jobs {
        sqlx::query(
            "INSERT OR IGNORE INTO analysis_jobs
                 (id, asset_id, job_type, state, priority, attempts, created_at)
             VALUES (?, ?, ?, 'pending', ?, 0, ?)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(asset_id)
        .bind(job_type)
        .bind(priority)
        .bind(now)
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// 删掉缩略图行并返回磁盘路径，由调用方在事务外删文件。
async fn take_thumbnail_paths(
    pool: &SqlitePool,
    asset_id: &str,
) -> Result<Vec<String>, sqlx::Error> {
    let rows: Vec<(String,)> =
        sqlx::query_as("SELECT file_path FROM thumbnails WHERE asset_id = ?")
            .bind(asset_id)
            .fetch_all(pool)
            .await?;
    sqlx::query("DELETE FROM thumbnails WHERE asset_id = ?")
        .bind(asset_id)
        .execute(pool)
        .await?;
    Ok(rows.into_iter().map(|(path,)| path).collect())
}

/// 把当前记录合并到哈希相同的另一条记录：软删自己、迁移项目引用、删缩略图。
async fn merge_into_existing(
    pool: &SqlitePool,
    asset_id: &str,
    fast_hash: &str,
    now: &str,
    attach_project_id: Option<&str>,
) -> anyhow::Result<Vec<String>> {
    let target: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM assets
         WHERE fast_hash = ? AND deleted_at IS NULL AND id <> ?
         LIMIT 1",
    )
    .bind(fast_hash)
    .bind(asset_id)
    .fetch_optional(pool)
    .await?;

    let Some((target_id,)) = target else {
        // 竞态下对方也被删了：把错误上抛，让这一轮扫描记 failed，而不是静默丢文件。
        anyhow::bail!("哈希冲突但找不到目标记录: {fast_hash}");
    };

    let paths = take_thumbnail_paths(pool, asset_id).await?;

    sqlx::query(
        "INSERT OR IGNORE INTO asset_projects (asset_id, project_id)
         SELECT ?, project_id FROM asset_projects WHERE asset_id = ?",
    )
    .bind(&target_id)
    .bind(asset_id)
    .execute(pool)
    .await?;

    sqlx::query("DELETE FROM asset_projects WHERE asset_id = ?")
        .bind(asset_id)
        .execute(pool)
        .await?;

    if let Some(project_id) = attach_project_id {
        sqlx::query("INSERT OR IGNORE INTO asset_projects (asset_id, project_id) VALUES (?, ?)")
            .bind(&target_id)
            .bind(project_id)
            .execute(pool)
            .await?;
    }

    sqlx::query("UPDATE assets SET deleted_at = ?, updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(now)
        .bind(asset_id)
        .execute(pool)
        .await?;

    Ok(paths)
}

fn is_unique_violation(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(database) if database.is_unique_violation())
}

async fn remove_files(paths: &[String]) {
    for path in paths {
        if let Err(error) = tokio::fs::remove_file(path).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path, %error, "删除旧缩略图失败");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::analysis;

    async fn test_db() -> (Db, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::connect(&dir.path().join("scan.db")).await.unwrap();
        (db, dir)
    }

    async fn asset_count(db: &Db) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL")
            .fetch_one(db.pool())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn same_hash_at_new_path_moves_record() {
        let (db, dir) = test_db().await;
        let first = dir.path().join("a.png");
        std::fs::write(&first, b"same-content").unwrap();
        assert_eq!(
            process_file(&db, &first, &None).await.unwrap(),
            ProcessOutcome::Inserted
        );

        // 真正的移动：旧路径已经不在了。
        std::fs::remove_file(&first).unwrap();
        let second = dir.path().join("b.png");
        std::fs::write(&second, b"same-content").unwrap();
        assert_eq!(
            process_file(&db, &second, &None).await.unwrap(),
            ProcessOutcome::Updated
        );

        assert_eq!(asset_count(&db).await, 1);
        let path: String = sqlx::query_scalar("SELECT file_path FROM assets LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(path, path_utils::normalize_for_db(&second));
    }

    #[tokio::test]
    async fn copy_of_existing_file_does_not_steal_the_path() {
        let (db, dir) = test_db().await;
        let first = dir.path().join("a.png");
        std::fs::write(&first, b"same-content").unwrap();
        process_file(&db, &first, &None).await.unwrap();

        // 副本：原文件还在，不能被当成“移动”。
        let copy = dir.path().join("a-copy.png");
        std::fs::write(&copy, b"same-content").unwrap();
        assert_eq!(
            process_file(&db, &copy, &None).await.unwrap(),
            ProcessOutcome::Duplicate
        );

        assert_eq!(asset_count(&db).await, 1);
        let path: String = sqlx::query_scalar("SELECT file_path FROM assets LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(
            path,
            path_utils::normalize_for_db(&first),
            "副本不应改写原记录路径"
        );
    }

    #[tokio::test]
    async fn content_change_keeps_single_row_and_clears_full_hash() {
        let (db, dir) = test_db().await;
        let file = dir.path().join("c.png");
        std::fs::write(&file, b"v1").unwrap();
        process_file(&db, &file, &None).await.unwrap();

        let old_hash: String = sqlx::query_scalar("SELECT fast_hash FROM assets LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        sqlx::query("UPDATE assets SET full_hash = 'stale'")
            .execute(db.pool())
            .await
            .unwrap();

        std::fs::write(&file, b"v2-different").unwrap();
        assert_eq!(
            process_file(&db, &file, &None).await.unwrap(),
            ProcessOutcome::Updated
        );

        assert_eq!(asset_count(&db).await, 1);
        let (hash, full_hash): (String, Option<String>) =
            sqlx::query_as("SELECT fast_hash, full_hash FROM assets LIMIT 1")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_ne!(hash, old_hash);
        assert!(full_hash.is_none(), "内容变了必须清空 full_hash");
    }

    #[tokio::test]
    async fn unchanged_file_only_attaches_project() {
        let (db, dir) = test_db().await;
        let file = dir.path().join("d.png");
        std::fs::write(&file, b"stable").unwrap();
        process_file(&db, &file, &None).await.unwrap();

        assert_eq!(
            process_file(&db, &file, &Some("p1".to_string()))
                .await
                .unwrap(),
            ProcessOutcome::Unchanged
        );
        let projects: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_projects")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(projects, 1);
        assert_eq!(asset_count(&db).await, 1);
    }

    #[tokio::test]
    async fn insert_enqueues_thumbnail_hash_and_color_jobs() {
        let (db, dir) = test_db().await;
        let file = dir.path().join("e.png");
        std::fs::write(&file, b"jobs").unwrap();
        process_file(&db, &file, &None).await.unwrap();

        let types: Vec<(String,)> =
            sqlx::query_as("SELECT job_type FROM analysis_jobs ORDER BY job_type")
                .fetch_all(db.pool())
                .await
                .unwrap();
        let types: Vec<String> = types.into_iter().map(|(t,)| t).collect();
        assert_eq!(
            types,
            vec![
                "color".to_string(),
                "embed".to_string(),
                "hash_full".to_string(),
                "thumbnail".to_string()
            ]
        );
    }

    #[tokio::test]
    async fn non_image_insert_skips_color_job() {
        let (db, dir) = test_db().await;
        let file = dir.path().join("clip.mp4");
        std::fs::write(&file, b"jobs").unwrap();
        process_file(&db, &file, &None).await.unwrap();

        let color_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'color'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(color_jobs, 0, "视频不该入颜色任务");

        let embed_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'embed'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(embed_jobs, 1, "视频应入 embed（等缩略图）");
    }

    #[test]
    fn builtin_ignored_files_are_filtered_but_unknown_formats_are_admitted() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".DS_Store"), b"x").unwrap();
        std::fs::write(dir.path().join("Thumbs.db"), b"x").unwrap();
        std::fs::write(dir.path().join("a.png"), b"x").unwrap();
        std::fs::write(dir.path().join("download.tmp"), b"x").unwrap();
        // 准入是 default-allow：未知扩展名不再由代码拦，只由过滤规则决定。
        std::fs::write(dir.path().join("tool.exe"), b"x").unwrap();
        std::fs::write(dir.path().join("dump.sql"), b"x").unwrap();
        std::fs::create_dir_all(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub/b.mp4"), b"x").unwrap();

        let collected = collect_files(
            &[dir.path().to_path_buf()],
            &CancellationToken::new(),
            &CompiledFilter::empty(),
        );
        let names: Vec<String> = collected
            .files
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().to_string())
            .collect();

        assert!(names.contains(&"a.png".to_string()));
        assert!(names.contains(&"b.mp4".to_string()));
        assert!(!names.contains(&".DS_Store".to_string()));
        assert!(!names.contains(&"Thumbs.db".to_string()));
        assert!(!names.contains(&"download.tmp".to_string()));
        assert!(
            names.contains(&"tool.exe".to_string()),
            "未知扩展名应放行，收不收由过滤规则决定"
        );
        assert!(names.contains(&"dump.sql".to_string()));
        // 内置规则挡掉的三个文件要计入 filtered，界面才能解释「为什么没东西入库」。
        assert_eq!(collected.filtered, 3);
        assert_eq!(collected.skipped, 0);
    }

    #[test]
    fn extensionless_files_are_skipped() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("no_extension"), b"x").unwrap();
        std::fs::write(dir.path().join("keep.png"), b"x").unwrap();

        let collected = collect_files(
            &[dir.path().to_path_buf()],
            &CancellationToken::new(),
            &CompiledFilter::empty(),
        );
        let names: Vec<String> = collected
            .files
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().to_string())
            .collect();

        assert_eq!(names, vec!["keep.png".to_string()]);
        assert_eq!(collected.skipped, 1);
    }

    /// 未知格式能入库，但不该建缩略图（占位图纯浪费）。
    #[tokio::test]
    async fn unknown_format_is_admitted_without_thumbnail_job() {
        let (db, dir) = test_db().await;
        let file = dir.path().join("dump.sql");
        std::fs::write(&file, b"-- dump").unwrap();

        let collected = collect_files(
            &[file.clone()],
            &CancellationToken::new(),
            &CompiledFilter::empty(),
        );
        assert_eq!(collected.files.len(), 1, "单文件准入不再看扩展名");

        assert_eq!(
            process_file(&db, &file, &None).await.unwrap(),
            ProcessOutcome::Inserted
        );

        let thumbnail_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'thumbnail'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(thumbnail_jobs, 0, "未知格式不该生成占位图");

        let hash_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'hash_full'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(hash_jobs, 1, "完整哈希仍然要算");
    }

    /// 用户规则要在**目录层**剪枝：`node_modules` 整棵子树都不进入遍历。
    #[test]
    fn filter_rules_prune_directories_during_collect() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("node_modules/pkg")).unwrap();
        std::fs::write(dir.path().join("node_modules/pkg/a.png"), b"x").unwrap();
        std::fs::write(dir.path().join("node_modules/b.png"), b"x").unwrap();
        std::fs::create_dir_all(dir.path().join("photos")).unwrap();
        std::fs::write(dir.path().join("photos/keep.png"), b"x").unwrap();

        let filter = CompiledFilter::compile("node_modules/\n", &[dir.path().to_path_buf()]);
        let collected = collect_files(
            &[dir.path().to_path_buf()],
            &CancellationToken::new(),
            &filter,
        );
        let names: Vec<String> = collected
            .files
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().to_string())
            .collect();

        assert_eq!(names, vec!["keep.png".to_string()]);
    }

    /// 单文件入口也要过规则：直接选了被排除目录里的文件同样跳过。
    ///
    /// 计入 `filtered` 而不是 `skipped`：这是「规则拦的」，用户能去设置页改。
    #[test]
    fn filter_rules_apply_to_single_file_root() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("node_modules")).unwrap();
        let file = dir.path().join("node_modules/a.png");
        std::fs::write(&file, b"x").unwrap();

        // 规则必须相对**目录根**编译：扫描根自身是豁免的（用户显式指定就该照扫），
        // 把文件本身当根会让 `node_modules/` 失效。
        let filter = CompiledFilter::compile("node_modules/\n", &[dir.path().to_path_buf()]);
        let collected = collect_files(&[file], &CancellationToken::new(), &filter);

        assert!(collected.files.is_empty());
        assert_eq!(collected.filtered, 1);
        assert_eq!(collected.skipped, 0);
    }

    #[tokio::test]
    async fn scan_registry_tracks_state_and_cancel() {
        let (db, dir) = test_db().await;
        // 扫描根必须是独立子目录：库文件 `scan.db(-wal/-shm)` 就在 tempdir 里，
        // 准入放开后它们也是「有扩展名的文件」，扫到同一个目录会污染计数。
        let input = dir.path().join("input");
        std::fs::create_dir_all(&input).unwrap();
        let file = input.join("f.png");
        std::fs::write(&file, b"scan").unwrap();

        let registry = ScanRegistry::default();
        let request = ScanRequest {
            paths: vec![input.to_string_lossy().to_string()],
            project_id: None,
        };
        let scan_id = start_scan(
            &registry,
            db.clone(),
            analysis::event_channel(),
            Arc::new(ScanFilter::new(dir.path())),
            &request,
        )
        .unwrap();

        // 等扫描结束。
        for _ in 0..100 {
            if registry.snapshot(&scan_id).map(|s| s.state) == Some(ScanState::Done) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let status = registry.snapshot(&scan_id).unwrap();
        assert_eq!(status.state, ScanState::Done);
        assert_eq!(status.total, 1);
        assert_eq!(status.scanned, 1);

        registry.cancel(&scan_id).expect("已存在的扫描取消应幂等");
        assert!(registry.cancel("missing").is_none());
    }
}
