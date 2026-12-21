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
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use hdm_api_contract::{NotificationKind, ScanMode, ScanRequest, ScanState, ScanStatusResponse};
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
    notifications::NotificationHub,
    scan_filter::{CompiledFilter, ScanFilter},
    search, thumbnail, virtual_folder,
};

/// 单文件上限默认值 4GB：超过直接跳过并告警，不中断整次扫描。
///
/// 实际生效值可被设置页 `scan.max_file_size_mb` 覆盖，见 [`max_file_size`]。
pub const DEFAULT_MAX_FILE_SIZE: u64 = 4 * 1024 * 1024 * 1024;

/// 运行时可调的单文件上限（字节）。
///
/// 用进程级原子变量而不是给每个函数加参数：上限在 scanner 的 4 处准入判定和
/// watcher 的 1 处都要用，逐个传参要污染 5 层调用链，收益不抵成本。
/// 读取是纳秒级，且在「已经拿到 metadata」之后才发生，不构成热点。
static MAX_FILE_SIZE: AtomicU64 = AtomicU64::new(DEFAULT_MAX_FILE_SIZE);

/// 当前生效的单文件上限（字节）。
pub fn max_file_size() -> u64 {
    MAX_FILE_SIZE.load(Ordering::Relaxed)
}

/// 更新单文件上限。低于 1MB 视为异常值忽略——否则一个手滑的设置会让扫描全军覆没。
pub fn set_max_file_size(bytes: u64) {
    if bytes >= 1024 * 1024 {
        MAX_FILE_SIZE.store(bytes, Ordering::Relaxed);
    }
}

/// 启动时从全局库读回 `scan.max_file_size_mb`。读失败不致命，用默认继续。
pub async fn apply_stored_max_file_size(global: &Db) {
    use sqlx::Row;
    let row = sqlx::query("SELECT value FROM app_settings WHERE key = 'scan.max_file_size_mb'")
        .fetch_optional(global.pool())
        .await;
    let Ok(Some(row)) = row else {
        return;
    };
    let Ok(value): Result<String, _> = row.try_get("value") else {
        return;
    };
    if let Ok(mb) = value.parse::<u64>() {
        set_max_file_size(mb * 1024 * 1024);
    }
}

/// 托管副本文件名主干上限（Windows 路径总长有限）。
const MANAGED_STEM_CHARS: usize = 60;
/// 托管副本同目录撞名的重试次数，用尽后退回 uuid 前缀。
const MANAGED_NAME_TRIES: u32 = 200;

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
    /// 文件系统 mtime（UTC RFC3339）；拿不到时为 `None`，查询端回落 created_at。
    file_modified_at: Option<String>,
    /// `reference`（原地索引）或 `managed`（库内托管）。
    storage_mode: &'static str,
    /// 托管素材相对库根的路径；reference 传 `None`。
    rel_path: Option<String>,
    /// 托管前的原始位置（仅溯源，不参与路径解析）。
    source_path: Option<String>,
}

/// 存储语义。原地索引与库内托管只在“路径怎么写”上不同，其余去重逻辑完全复用。
#[derive(Debug, Clone, Default)]
struct StorageFacts {
    mode: &'static str,
    rel_path: Option<String>,
    source_path: Option<String>,
}

impl StorageFacts {
    const REFERENCE: Self = Self {
        mode: "reference",
        rel_path: None,
        source_path: None,
    };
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
    /// 按源目录新建的虚拟文件夹个数（`mirror_folders` 才可能非 0）。
    pub mirrored: AtomicU64,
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
            mirrored: AtomicU64::new(0),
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
            mirrored_folders: self.mirrored.load(Ordering::Relaxed),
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

/// `auto` 模式下单个文件该用的存储策略（迭代 46）。
///
/// 单文件根（`auto_file_roots` 里的）复制进库，目录里遍历出来的文件原位索引。
/// 前端拖拽只传路径、拿不到文件/目录类型，分流全靠服务端这一步。
fn auto_mode_for(file: &Path, auto_file_roots: &HashSet<PathBuf>) -> ScanMode {
    if auto_file_roots.contains(file) {
        ScanMode::Copy
    } else {
        ScanMode::Index
    }
}

/// 镜像虚拟文件夹时，一个文件该落在哪：`(顶层夹名, 相对目录各段)`。
///
/// 顶层夹用扫描根自己的名字（扫 `D:\照片\2024` 就建「2024」），相对段取自
/// 文件相对根的那截路径 —— 于是源目录层级被一比一复制成虚拟夹层级。
/// 根是磁盘根目录（`C:\` 没有 `file_name`）时退回「导入」。
fn mirror_target(root: &Path, file: &Path) -> Option<(String, Vec<String>)> {
    let top = root
        .file_name()
        .map(|name| name.to_string_lossy().trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "导入".to_string());

    let parts = file
        .parent()
        .and_then(|parent| parent.strip_prefix(root).ok())
        .map(|relative| {
            relative
                .components()
                .filter_map(|component| match component {
                    std::path::Component::Normal(part) => Some(part.to_string_lossy().to_string()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();

    Some((top, parts))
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
    global: Db,
    library_id: String,
    config: Arc<crate::config::ServerConfig>,
    events: broadcast::Sender<SseEvent>,
    notifications: Arc<NotificationHub>,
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

    let mode = request.mode;
    let mirror_folders = request.mirror_folders;
    let task_scan_id = scan_id.clone();
    let label = entry.label.clone();
    tokio::spawn(async move {
        run_scan(
            db,
            global,
            library_id,
            config,
            events,
            notifications,
            entry,
            task_scan_id,
            label,
            roots,
            filter,
            mode,
            mirror_folders,
        )
        .await;
    });

    Ok(scan_id)
}

#[allow(clippy::too_many_arguments)]
async fn run_scan(
    db: Db,
    global: Db,
    library_id: String,
    config: Arc<crate::config::ServerConfig>,
    events: broadcast::Sender<SseEvent>,
    notifications: Arc<NotificationHub>,
    entry: Arc<ScanEntry>,
    scan_id: String,
    label: String,
    roots: Vec<PathBuf>,
    filter: Arc<ScanFilter>,
    mode: ScanMode,
    // 复制 / 移动进库后按源目录层级建虚拟文件夹（`ScanRequest::mirror_folders`）。
    mirror_folders: bool,
) {
    // `auto` 模式（系统拖拽）：单文件根走 copy 进库，目录根走 index 原位索引。
    // 前端拿不到拖拽项是文件还是目录，判断只能放服务端；这里先把单文件根记下来，
    // 遍历得到的每个文件只要等于某个单文件根就按 copy 处理。
    let auto_file_roots: HashSet<PathBuf> = if mode == ScanMode::Auto {
        roots
            .iter()
            .filter(|root| std::fs::metadata(root).is_ok_and(|m| m.is_file()))
            .cloned()
            .collect()
    } else {
        HashSet::new()
    };

    // 枚举文件可能涉及大量 stat，放 blocking 线程池，别占着 async worker。
    let collect_cancel = entry.cancel.clone();
    // 过滤规则按本次扫描的根编译一次：规则语义是「相对每个根」，
    // 所以必须在拿到 roots 之后才能建匹配器。
    let compiled = filter.compile(&roots);
    // 遍历闭包是 `move`，roots 后面还要用来算相对层级，所以给遍历一份副本。
    let walk_roots = roots.clone();
    let collected =
        tokio::task::spawn_blocking(move || collect_files(&walk_roots, &collect_cancel, &compiled))
            .await;

    let collected = match collected {
        Ok(collected) => collected,
        Err(error) => {
            let message = format!("扫描任务异常: {error}");
            entry.set_state(ScanState::Failed);
            entry.set_error(message.clone());
            let _ = events.send(SseEvent::ScanDone(done_payload(
                &entry,
                &scan_id,
                ScanState::Failed,
            )));
            notifications.push(
                NotificationKind::ScanFailed,
                "扫描失败",
                format!("{label}：{message}"),
                library_id,
                "",
            );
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

    // 复制 / 移动进库时可选镜像虚拟文件夹：扫描期间只在内存累积，
    // 结束时一次事务提交（虚拟夹树是单行 JSON，逐文件写会放大到不可接受）。
    let mut mirror = if mirror_folders && matches!(mode, ScanMode::Copy | ScanMode::Move) {
        match virtual_folder::MirrorBuilder::new(&db).await {
            Ok(builder) => Some(builder),
            Err(error) => {
                // 建夹失败不该拖垮入库：素材照常进库，只是左侧树里没有对应夹。
                tracing::warn!(%error, "初始化镜像文件夹失败，本次不建虚拟文件夹");
                None
            }
        }
    } else {
        None
    };

    let mut last_push = Instant::now();
    let mut cancelled = false;

    for (index, item) in collected.files.iter().enumerate() {
        if entry.cancel.is_cancelled() {
            cancelled = true;
            break;
        }

        let file = item.path.as_path();
        // auto：单文件根复制进库，其余（目录里遍历出的文件）原位索引。
        let effective_mode = if mode == ScanMode::Auto {
            auto_mode_for(file, &auto_file_roots)
        } else {
            mode
        };
        let processed: anyhow::Result<ManagedIngest> = match effective_mode {
            ScanMode::Index => process_file(&db, &global, &library_id, file)
                .await
                .map(ManagedIngest::plain),
            ScanMode::Copy => ingest_managed(&db, &global, &library_id, &config, file, false).await,
            ScanMode::Move => ingest_managed(&db, &global, &library_id, &config, file, true).await,
            ScanMode::Auto => unreachable!("auto 已在上面解析为 copy/index"),
        };

        match processed {
            Ok(result) => {
                match result.outcome {
                    ProcessOutcome::Inserted => {
                        entry.inserted.fetch_add(1, Ordering::Relaxed);
                    }
                    ProcessOutcome::Updated => {
                        entry.updated.fetch_add(1, Ordering::Relaxed);
                    }
                    ProcessOutcome::Merged
                    | ProcessOutcome::Duplicate
                    | ProcessOutcome::Unchanged => {
                        entry.duplicates.fetch_add(1, Ordering::Relaxed);
                    }
                    ProcessOutcome::Skipped => {
                        entry.skipped.fetch_add(1, Ordering::Relaxed);
                    }
                }

                // 只有真正登记了的素材才有 id 可挂；重复/跳过的自然不进镜像。
                if let (Some(builder), Some(asset_id)) = (mirror.as_mut(), result.asset_id) {
                    if let Some(root) = roots.get(item.root_index) {
                        // 单文件根没有目录层级可言，不镜像（素材本身已入库）。
                        if root.is_dir() {
                            if let Some((top, parts)) = mirror_target(root, file) {
                                let folder_id = builder.ensure_dir(&top, &parts);
                                builder.attach(folder_id, asset_id);
                            }
                        }
                    }
                }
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

    if let Some(builder) = mirror {
        match builder.commit(&db).await {
            Ok(created) => {
                entry.mirrored.store(created, Ordering::Relaxed);
            }
            Err(error) => tracing::warn!(%error, "提交镜像虚拟文件夹失败"),
        }
    }

    let state = if cancelled {
        ScanState::Cancelled
    } else {
        ScanState::Done
    };
    entry.set_state(state);
    let _ = events.send(SseEvent::ScanDone(done_payload(&entry, &scan_id, state)));

    let failed_files = entry.failed.load(Ordering::Relaxed);
    if !cancelled && failed_files > 0 {
        notifications.push(
            NotificationKind::ScanWarning,
            "扫描部分失败",
            format!("{label}：{failed_files} 个文件未能入库"),
            library_id,
            "",
        );
    }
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

/// 遍历出来的单个待处理文件。
struct CollectedFile {
    path: PathBuf,
    /// 所属扫描根在 `roots` 里的下标。镜像虚拟文件夹要用它算相对目录层级，
    /// 光有绝对路径反推不出「哪个根下的第几层」。
    root_index: usize,
}

struct Collected {
    files: Vec<CollectedFile>,
    /// 规则挡掉的个数（用户规则 + 内置规则）。
    filtered: u64,
    /// 其余跳过原因：无扩展名、超过单文件上限、读取失败。
    skipped: u64,
}

/// 先遍历出完整文件列表：这样 `total` 一开始就是准的，进度条不会跳。
///
/// **准入只由过滤规则决定（default-allow）**：这里不再有扩展名白名单。
/// 扩展名清单降级为能力声明，只影响缩略图/embedding/预览怎么处理，不影响能否入库。
///
/// `filter` 在**目录层就剪枝**，所以 `node_modules/` 这类规则能真正省掉整棵子树的
/// 遍历，而不是逐个文件判定。
fn collect_files(
    roots: &[PathBuf],
    cancel: &CancellationToken,
    filter: &CompiledFilter,
) -> Collected {
    let mut files = Vec::new();
    let mut filtered = 0u64;
    let mut skipped = 0u64;

    for (root_index, root) in roots.iter().enumerate() {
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
                if !is_admissible(root) || metadata.len() > max_file_size() {
                    skipped += 1;
                    continue;
                }
                files.push(CollectedFile {
                    path: root.clone(),
                    root_index,
                });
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
                if metadata.len() > max_file_size() {
                    tracing::warn!(path = %path.display(), size = metadata.len(), limit = max_file_size(), "文件超过单文件上限，跳过");
                    skipped += 1;
                    continue;
                }
            }

            files.push(CollectedFile {
                path: path.to_path_buf(),
                root_index,
            });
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

/// 原地索引一个文件（默认语义，监控/链接导入走这里）。调用方负责并发与计数。
pub async fn process_file(
    db: &Db,
    global: &Db,
    library_id: &str,
    path: &Path,
) -> anyhow::Result<ProcessOutcome> {
    process_file_inner(db, global, library_id, path, StorageFacts::REFERENCE, None).await
}

/// 处理一个**库内**文件（导入/下载/截图/托管拷贝）：标 `managed` 并记录相对路径。
pub async fn process_file_managed(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &crate::config::ServerConfig,
    path: &Path,
    source_path: Option<String>,
) -> anyhow::Result<ProcessOutcome> {
    process_file_managed_in(
        db,
        global,
        library_id,
        &config.data_dir,
        path,
        source_path,
        None,
    )
    .await
}

/// 同上，但直接给库根而不是整个配置。
pub async fn process_file_managed_in(
    db: &Db,
    global: &Db,
    library_id: &str,
    library_root: &Path,
    path: &Path,
    source_path: Option<String>,
    forced_id: Option<String>,
) -> anyhow::Result<ProcessOutcome> {
    let storage = StorageFacts {
        mode: "managed",
        rel_path: Some(relative_to_library(library_root, path)),
        source_path,
    };
    process_file_inner(db, global, library_id, path, storage, forced_id).await
}

/// 托管入库（复制 / 移动进库）的结果。
///
/// `asset_id` 只在**真正新登记或更新**时给出：镜像虚拟文件夹要靠它把素材
/// 挂到对应夹里，重复 / 跳过没有可挂的记录。
pub struct ManagedIngest {
    pub outcome: ProcessOutcome,
    pub asset_id: Option<String>,
}

impl ManagedIngest {
    fn plain(outcome: ProcessOutcome) -> Self {
        Self {
            outcome,
            asset_id: None,
        }
    }
}

/// 复制 / 移动入库：文件先拷进 `{库根}/assets/{asset_id}/原名`，再按 `managed` 登记。
///
/// 每个素材独占一个以 id 命名的文件夹，缩略图（analysis worker 生成）也放这个
/// 文件夹里，做到「素材与缩略图同目录」（迭代 47）。因此这里必须先生成 id，
/// 目录名与 `assets.id` 一致，并把这个 id 贯穿传给 `insert_new`。
///
/// 去重先于拷贝：同 `fast_hash` 已存在就直接报重复，**不复制也不删源**，
/// 避免「把一份重复文件搬进库、把原文件删掉」这种不可逆操作。
///
/// 移动只在整个流程成功后删源：先拷 → 登记 → 成功才删，失败只清掉库内副本。
pub async fn ingest_managed(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &crate::config::ServerConfig,
    source: &Path,
    move_source: bool,
) -> anyhow::Result<ManagedIngest> {
    let metadata = match tokio::fs::metadata(source).await {
        Ok(metadata) => metadata,
        Err(error) => {
            tracing::warn!(path = %source.display(), %error, "读取待入库文件失败，跳过");
            return Ok(ManagedIngest::plain(ProcessOutcome::Skipped));
        }
    };
    if !metadata.is_file() {
        return Ok(ManagedIngest::plain(ProcessOutcome::Skipped));
    }
    if metadata.len() > max_file_size() {
        tracing::warn!(path = %source.display(), limit = max_file_size(), "文件超过单文件上限，跳过");
        return Ok(ManagedIngest::plain(ProcessOutcome::Skipped));
    }

    let fast_hash = compute_fast_hash(source).await?;
    let same: Option<(String,)> =
        sqlx::query_as("SELECT id FROM assets WHERE fast_hash = ? AND deleted_at IS NULL LIMIT 1")
            .bind(&fast_hash)
            .fetch_optional(db.pool())
            .await?;
    if same.is_some() {
        return Ok(ManagedIngest::plain(ProcessOutcome::Duplicate));
    }

    // 素材独占一个以 id 命名的文件夹：{库根}/assets/{id}/原名。
    // 先生成 id（原 insert_new 内部才生成），目录名与 assets.id 保持一致。
    let asset_id = uuid::Uuid::now_v7().to_string();
    let directory = config.assets_dir().join(&asset_id);
    tokio::fs::create_dir_all(&directory).await?;
    // 独占目录里不会撞名，保留原名即可（去掉月份目录的 -1/-2 撞名序号逻辑）。
    let destination = managed_destination(&directory, source).await;

    let from = source.to_path_buf();
    let to = destination.clone();
    let copied = tokio::task::spawn_blocking(move || std::fs::copy(&from, &to))
        .await
        .map_err(|error| anyhow::anyhow!("复制入库任务 panic: {error}"))?;
    if let Err(error) = copied {
        tracing::warn!(path = %source.display(), %error, "复制到库内失败");
        let _ = tokio::fs::remove_dir_all(&directory).await;
        return Ok(ManagedIngest::plain(ProcessOutcome::Skipped));
    }

    let source_path = Some(path_utils::normalize_for_db(source));
    match process_file_managed_in(
        db,
        global,
        library_id,
        &config.data_dir,
        &destination,
        source_path,
        Some(asset_id.clone()),
    )
    .await
    {
        Ok(outcome) => {
            // 没真正插入（并发撞车/重复）：清掉刚建的独占目录，别留空壳。
            if matches!(
                outcome,
                ProcessOutcome::Unchanged | ProcessOutcome::Duplicate | ProcessOutcome::Skipped
            ) {
                let _ = tokio::fs::remove_dir_all(&directory).await;
            }
            let registered = matches!(outcome, ProcessOutcome::Inserted | ProcessOutcome::Updated);
            // 移动：登记成功后才删源，失败不删（库里那份由上面清掉）。
            if move_source && registered {
                if let Err(error) = tokio::fs::remove_file(source).await {
                    tracing::warn!(path = %source.display(), %error, "删除移动源文件失败，已保留副本");
                }
            }
            Ok(ManagedIngest {
                outcome,
                // 只有真正登记了才有可挂的 id；重复/跳过交给调用方按 outcome 计数。
                asset_id: registered.then_some(asset_id),
            })
        }
        Err(error) => {
            // 登记失败：整个独占目录都清掉（里面有刚拷进来的文件）。
            let _ = tokio::fs::remove_dir_all(&directory).await;
            Err(error)
        }
    }
}

/// 托管副本在库内的文件名：**保留原名**，撞名才加 `-1`、`-2`。
///
/// 用 uuid 当文件名虽然永不撞名，但用户在库里/资源管理器里看到一串 uuid 等于失忆，
/// 而且「复制进库」这种操作本来就该让人认得出原文件。撞名概率很低（同目录同扩展名
/// 且内容不同），真撞了加序号就够；序号也用尽时退回 uuid 兜底。
/// staging 文件归位的结果（迭代 48）。
pub(crate) struct StagedIngest {
    pub outcome: ProcessOutcome,
    /// 归位后的路径（已按 DB 口径 normalize）。`Inserted/Updated` 时它在库里；
    /// 判重时归位目录已清理，此路径仅用于调用方反查（通常查不到，与原行为一致）。
    pub file_path: String,
}

/// 把库内 staging 文件（imports/downloads 下）归位为 managed 素材（迭代 48）。
///
/// 与 `ingest_managed` 同样的结果：素材独占 `assets/{asset_id}/原名`，缩略图由
/// analysis worker 落到同目录。差别是源已在库内，用 rename（同盘）/ copy+remove
/// （跨盘）搬走，避免 imports/downloads 留下无人认领的副本。
///
/// 判重（`Duplicate/Unchanged/Skipped`）时 process_file_inner 不登记新路径，
/// 这里会把刚建的独占目录整个删掉，不留孤儿文件；调用方按 fast_hash 反查已有素材。
pub(crate) async fn ingest_staged(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &crate::config::ServerConfig,
    staged: &Path,
) -> anyhow::Result<StagedIngest> {
    let metadata = tokio::fs::metadata(staged).await?;
    if !metadata.is_file() {
        anyhow::bail!("待归位路径不是文件: {}", staged.display());
    }

    let asset_id = uuid::Uuid::now_v7().to_string();
    let directory = config.assets_dir().join(&asset_id);
    tokio::fs::create_dir_all(&directory).await?;
    let destination = managed_destination(&directory, staged).await;

    // 同盘 rename（瞬时、零拷贝）；跨盘退回 copy + remove。
    if tokio::fs::rename(staged, &destination).await.is_err() {
        if let Err(error) = tokio::fs::copy(staged, &destination).await {
            let _ = tokio::fs::remove_dir_all(&directory).await;
            return Err(error.into());
        }
        let _ = tokio::fs::remove_file(staged).await;
    }

    let outcome = process_file_managed_in(
        db,
        global,
        library_id,
        &config.data_dir,
        &destination,
        None,
        Some(asset_id.clone()),
    )
    .await;

    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => {
            let _ = tokio::fs::remove_dir_all(&directory).await;
            return Err(error);
        }
    };
    if !matches!(outcome, ProcessOutcome::Inserted | ProcessOutcome::Updated) {
        // 没真正入库：删掉整个独占目录（含刚搬进来的文件），别留无主副本。
        let _ = tokio::fs::remove_dir_all(&directory).await;
    }

    Ok(StagedIngest {
        outcome,
        file_path: path_utils::normalize_for_db(&destination),
    })
}

async fn managed_destination(directory: &Path, source: &Path) -> PathBuf {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_string())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "asset".to_string());
    // Windows 路径总长有限，和截图/blob 命名保持同一口径。
    let stem: String = stem.chars().take(MANAGED_STEM_CHARS).collect();
    let extension = extension_of(source).unwrap_or_else(|| "bin".to_string());

    let mut candidate = directory.join(format!("{stem}.{extension}"));
    let mut index = 1u32;
    loop {
        if tokio::fs::metadata(&candidate).await.is_err() {
            return candidate;
        }
        if index > MANAGED_NAME_TRIES {
            return directory.join(format!("{}-{stem}.{extension}", uuid::Uuid::now_v7()));
        }
        candidate = directory.join(format!("{stem}-{index}.{extension}"));
        index += 1;
    }
}

/// 相对库根的路径（存库用）；无法相对化时退回绝对路径，至少不会丢文件。
fn relative_to_library(library_root: &Path, path: &Path) -> String {
    let root = path_utils::canonicalize_lossy(library_root);
    let absolute = path_utils::canonicalize_lossy(path);
    match absolute.strip_prefix(&root) {
        Ok(relative) => relative.to_string_lossy().to_string(),
        Err(_) => absolute.to_string_lossy().to_string(),
    }
}

/// 处理单个文件。调用方负责并发与计数。
async fn process_file_inner(
    db: &Db,
    global: &Db,
    library_id: &str,
    path: &Path,
    storage: StorageFacts,
    forced_id: Option<String>,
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
    if metadata.len() > max_file_size() {
        tracing::warn!(path = %path.display(), limit = max_file_size(), "文件超过单文件上限，跳过");
        return Ok(ProcessOutcome::Skipped);
    }

    let file_path = path_utils::normalize_for_db(path);
    let file_modified_at = file_modified_rfc3339(&metadata);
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
    let existing: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT id, fast_hash, file_modified_at FROM assets WHERE file_path = ? AND deleted_at IS NULL",
    )
    .bind(&file_path)
    .fetch_optional(db.pool())
    .await?;

    if let Some((asset_id, previous_hash, previous_modified_at)) = existing {
        let fast_hash = compute_fast_hash(path).await?;

        if previous_hash.as_deref() == Some(fast_hash.as_str()) {
            // 内容没变但文件被 touch（或旧数据回填过默认值）：只刷新 mtime，不重跑分析。
            if let Some(current) = file_modified_at.as_deref() {
                if previous_modified_at.as_deref() != Some(current) {
                    sqlx::query(
                        "UPDATE assets SET file_modified_at = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(current)
                    .bind(utils::now_rfc3339())
                    .bind(&asset_id)
                    .execute(db.pool())
                    .await?;
                }
            }
            return Ok(ProcessOutcome::Unchanged);
        }

        return replace_content(
            db,
            global,
            library_id,
            asset_id,
            FileFacts {
                file_path,
                file_name,
                extension,
                mime_type,
                file_size: metadata.len() as i64,
                fast_hash,
                now: utils::now_rfc3339(),
                file_modified_at: file_modified_at.clone(),
                storage_mode: storage.mode,
                rel_path: storage.rel_path.clone(),
                source_path: storage.source_path.clone(),
            },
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
                file_modified_at: file_modified_at.clone(),
                storage_mode: storage.mode,
                rel_path: storage.rel_path.clone(),
                source_path: storage.source_path.clone(),
            },
        )
        .await?;

        return Ok(outcome);
    }

    // 3. 全新文件：插入 + 入队。
    insert_new(
        db,
        global,
        library_id,
        forced_id,
        FileFacts {
            file_path,
            file_name,
            extension,
            mime_type,
            file_size: metadata.len() as i64,
            fast_hash,
            now: utils::now_rfc3339(),
            file_modified_at: file_modified_at.clone(),
            storage_mode: storage.mode,
            rel_path: storage.rel_path.clone(),
            source_path: storage.source_path.clone(),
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

/// 文件系统修改时间 → UTC RFC3339（与 created_at 同格式）；极端时间或平台不支持时返回 None。
fn file_modified_rfc3339(metadata: &std::fs::Metadata) -> Option<String> {
    let modified = metadata.modified().ok()?;
    let datetime: time::OffsetDateTime = modified.into();
    datetime
        .format(&time::format_description::well_known::Rfc3339)
        .ok()
}

/// 同路径内容变化：更新元数据、清空 full_hash、删旧缩略图、重新入队。
///
/// 如果新 fast_hash 撞上另一条记录（同内容已经在库里的另一个路径），
/// 把当前记录软删、引用迁到已有记录，而不是把唯一索引错误吞掉。
async fn replace_content(
    db: &Db,
    global: &Db,
    library_id: &str,
    asset_id: String,
    facts: FileFacts,
) -> anyhow::Result<ProcessOutcome> {
    let global = global.clone();
    let library_id = library_id.to_string();
    let (outcome, stale_thumbnails) = db
        .write(move |pool| async move {
            let update = sqlx::query(
                "UPDATE assets
                 SET file_name = ?, extension = ?, mime_type = ?, file_size = ?,
                     fast_hash = ?, full_hash = NULL, file_modified_at = ?,
                     color_dominant = NULL, color_palette = NULL,
                     color_h = NULL, color_s = NULL, color_v = NULL,
                     updated_at = ?
                 WHERE id = ?",
            )
            .bind(&facts.file_name)
            .bind(&facts.extension)
            .bind(&facts.mime_type)
            .bind(facts.file_size)
            .bind(&facts.fast_hash)
            .bind(&facts.file_modified_at)
            .bind(&facts.now)
            .bind(&asset_id)
            .execute(&pool)
            .await;

            match update {
                Ok(_) => {
                    let paths = take_thumbnail_paths(&pool, &asset_id).await?;
                    enqueue_default_jobs(
                        &global,
                        &library_id,
                        &asset_id,
                        facts.extension.as_deref(),
                        &facts.now,
                    )
                    .await
                    .map_err(|error| sqlx::Error::Protocol(error.to_string()))?;
                    // 文件名/路径可能变了，FTS 行要跟着重建。
                    search::reindex_asset_in(&pool, &asset_id).await?;
                    Ok((ProcessOutcome::Updated, paths))
                }
                Err(error) if is_unique_violation(&error) => {
                    tracing::warn!(
                        asset_id = %asset_id,
                        "内容更新后与新哈希冲突，按重复素材合并"
                    );
                    let paths =
                        merge_into_existing(&pool, &asset_id, &facts.fast_hash, &facts.now).await?;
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
                 file_modified_at = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&facts.file_path)
        .bind(&facts.file_name)
        .bind(&facts.extension)
        .bind(&facts.mime_type)
        .bind(facts.file_size)
        .bind(&facts.file_modified_at)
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

async fn insert_new(
    db: &Db,
    global: &Db,
    library_id: &str,
    forced_id: Option<String>,
    facts: FileFacts,
) -> anyhow::Result<ProcessOutcome> {
    let global = global.clone();
    let library_id = library_id.to_string();
    // 托管入库时目录名已用这个 id 建好，必须复用；其余入口现场生成。
    let id = forced_id.unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    db.write(move |pool| async move {
        let result = sqlx::query(
            "INSERT INTO assets
                 (id, file_path, file_name, extension, mime_type, file_size, fast_hash,
                  file_modified_at, storage_mode, rel_path, source_path, usage_status,
                  created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
             ON CONFLICT DO NOTHING",
        )
        .bind(&id)
        .bind(&facts.file_path)
        .bind(&facts.file_name)
        .bind(&facts.extension)
        .bind(&facts.mime_type)
        .bind(facts.file_size)
        .bind(&facts.fast_hash)
        .bind(&facts.file_modified_at)
        .bind(facts.storage_mode)
        .bind(&facts.rel_path)
        .bind(&facts.source_path)
        .bind(&facts.now)
        .bind(&facts.now)
        .execute(&pool)
        .await?;

        if result.rows_affected() == 0 {
            // 并发扫描/监控同时入同一文件：让另一边赢，这边当重复处理。
            return Ok(ProcessOutcome::Unchanged);
        }

        enqueue_default_jobs(
            &global,
            &library_id,
            &id,
            facts.extension.as_deref(),
            &facts.now,
        )
        .await
        .map_err(|error| sqlx::Error::Protocol(error.to_string()))?;
        // 新素材立即可搜：先建索引，再让 async 用主键继续。
        search::reindex_asset_in(&pool, &id).await?;
        Ok(ProcessOutcome::Inserted)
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
    global: &Db,
    library_id: &str,
    asset_id: &str,
    extension: Option<&str>,
    now: &str,
) -> anyhow::Result<()> {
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

    let library_id = library_id.to_string();
    let asset_id = asset_id.to_string();
    let now = now.to_string();
    global
        .write(move |pool| async move {
            for (job_type, priority) in jobs {
                sqlx::query(
                    "INSERT OR IGNORE INTO analysis_jobs
                         (id, library_id, asset_id, job_type, state, priority, attempts, created_at)
                     VALUES (?, ?, ?, ?, 'pending', ?, 0, ?)",
                )
                .bind(uuid::Uuid::now_v7().to_string())
                .bind(&library_id)
                .bind(&asset_id)
                .bind(job_type)
                .bind(priority)
                .bind(&now)
                .execute(&pool)
                .await?;
            }
            Ok(())
        })
        .await
}

/// 清掉资产的内联缩略图并返回磁盘路径，由调用方在事务外删文件（迭代 46）。
async fn take_thumbnail_paths(
    pool: &SqlitePool,
    asset_id: &str,
) -> Result<Vec<String>, sqlx::Error> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT thumbnail_path FROM assets WHERE id = ? AND thumbnail_path IS NOT NULL",
    )
    .bind(asset_id)
    .fetch_all(pool)
    .await?;
    sqlx::query(
        "UPDATE assets SET thumbnail_path = NULL, thumbnail_width = NULL, thumbnail_height = NULL WHERE id = ?",
    )
    .bind(asset_id)
    .execute(pool)
    .await?;
    Ok(rows.into_iter().map(|(path,)| path).collect())
}

/// 把当前记录合并到哈希相同的另一条记录：软删自己、删缩略图。
async fn merge_into_existing(
    pool: &SqlitePool,
    asset_id: &str,
    fast_hash: &str,
    now: &str,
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

    if target.is_none() {
        // 竞态下对方也被删了：把错误上抛，让这一轮扫描记 failed，而不是静默丢文件。
        anyhow::bail!("哈希冲突但找不到目标记录: {fast_hash}");
    }

    let paths = take_thumbnail_paths(pool, asset_id).await?;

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

    struct ScanFx {
        db: Db,
        global: Db,
        library_id: String,
        dir: tempfile::TempDir,
    }

    /// 镜像落点：顶层夹取扫描根名，其余按相对目录逐段展开。
    #[test]
    fn mirror_target_maps_relative_directories() {
        let (top, parts) = mirror_target(
            Path::new("D:/照片/2024"),
            Path::new("D:/照片/2024/春/a.png"),
        )
        .unwrap();
        assert_eq!(top, "2024");
        assert_eq!(parts, vec!["春".to_string()]);
    }

    /// 直接放在根下的文件没有子目录，应该挂在顶层夹上。
    #[test]
    fn mirror_target_of_root_level_file_has_no_subdir() {
        let (top, parts) =
            mirror_target(Path::new("D:/照片/2024"), Path::new("D:/照片/2024/a.png")).unwrap();
        assert_eq!(top, "2024");
        assert!(parts.is_empty());
    }

    async fn test_db() -> ScanFx {
        let fx = crate::test_support::dual_db().await;
        ScanFx {
            db: fx.library,
            global: fx.global,
            library_id: fx.library_id,
            dir: fx.dir,
        }
    }

    async fn asset_count(db: &Db) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE deleted_at IS NULL")
            .fetch_one(db.pool())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn same_hash_at_new_path_moves_record() {
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let first = dir.path().join("a.png");
        std::fs::write(&first, b"same-content").unwrap();
        assert_eq!(
            process_file(&db, &fx.global, &fx.library_id, &first)
                .await
                .unwrap(),
            ProcessOutcome::Inserted
        );

        // 真正的移动：旧路径已经不在了。
        std::fs::remove_file(&first).unwrap();
        let second = dir.path().join("b.png");
        std::fs::write(&second, b"same-content").unwrap();
        assert_eq!(
            process_file(&db, &fx.global, &fx.library_id, &second)
                .await
                .unwrap(),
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
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let first = dir.path().join("a.png");
        std::fs::write(&first, b"same-content").unwrap();
        process_file(&db, &fx.global, &fx.library_id, &first)
            .await
            .unwrap();

        // 副本：原文件还在，不能被当成“移动”。
        let copy = dir.path().join("a-copy.png");
        std::fs::write(&copy, b"same-content").unwrap();
        assert_eq!(
            process_file(&db, &fx.global, &fx.library_id, &copy)
                .await
                .unwrap(),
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
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let file = dir.path().join("c.png");
        std::fs::write(&file, b"v1").unwrap();
        process_file(&db, &fx.global, &fx.library_id, &file)
            .await
            .unwrap();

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
            process_file(&db, &fx.global, &fx.library_id, &file)
                .await
                .unwrap(),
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
    async fn unchanged_file_is_not_reinserted() {
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let file = dir.path().join("d.png");
        std::fs::write(&file, b"stable").unwrap();
        process_file(&db, &fx.global, &fx.library_id, &file)
            .await
            .unwrap();

        assert_eq!(
            process_file(&db, &fx.global, &fx.library_id, &file)
                .await
                .unwrap(),
            ProcessOutcome::Unchanged
        );
        assert_eq!(asset_count(&db).await, 1);
    }

    #[tokio::test]
    async fn insert_enqueues_thumbnail_hash_and_color_jobs() {
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let file = dir.path().join("e.png");
        std::fs::write(&file, b"jobs").unwrap();
        process_file(&db, &fx.global, &fx.library_id, &file)
            .await
            .unwrap();

        let types: Vec<(String,)> =
            sqlx::query_as("SELECT job_type FROM analysis_jobs ORDER BY job_type")
                .fetch_all(fx.global.pool())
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
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let file = dir.path().join("clip.mp4");
        std::fs::write(&file, b"jobs").unwrap();
        process_file(&db, &fx.global, &fx.library_id, &file)
            .await
            .unwrap();

        let color_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'color'")
                .fetch_one(fx.global.pool())
                .await
                .unwrap();
        assert_eq!(color_jobs, 0, "视频不该入颜色任务");

        let embed_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'embed'")
                .fetch_one(fx.global.pool())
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
            .map(|file| file.path.file_name().unwrap().to_string_lossy().to_string())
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
            .map(|file| file.path.file_name().unwrap().to_string_lossy().to_string())
            .collect();

        assert_eq!(names, vec!["keep.png".to_string()]);
        assert_eq!(collected.skipped, 1);
    }

    /// 未知格式能入库，但不该建缩略图（占位图纯浪费）。
    #[tokio::test]
    async fn unknown_format_is_admitted_without_thumbnail_job() {
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        let file = dir.path().join("dump.sql");
        std::fs::write(&file, b"-- dump").unwrap();

        let collected = collect_files(
            &[file.clone()],
            &CancellationToken::new(),
            &CompiledFilter::empty(),
        );
        assert_eq!(collected.files.len(), 1, "单文件准入不再看扩展名");

        assert_eq!(
            process_file(&db, &fx.global, &fx.library_id, &file)
                .await
                .unwrap(),
            ProcessOutcome::Inserted
        );

        let thumbnail_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'thumbnail'")
                .fetch_one(fx.global.pool())
                .await
                .unwrap();
        assert_eq!(thumbnail_jobs, 0, "未知格式不该生成占位图");

        let hash_jobs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_jobs WHERE job_type = 'hash_full'")
                .fetch_one(fx.global.pool())
                .await
                .unwrap();
        assert_eq!(hash_jobs, 1, "完整哈希仍然要算");
    }

    /// 迭代 46 / auto 模式：单文件根复制进库，目录里遍历出的文件原位索引。
    #[test]
    fn auto_mode_splits_single_file_from_directory_children() {
        let dir = tempfile::tempdir().unwrap();
        let loose = dir.path().join("loose.png");
        std::fs::write(&loose, b"x").unwrap();
        let nested = dir.path().join("photos");
        std::fs::create_dir_all(&nested).unwrap();
        let child = nested.join("child.png");
        std::fs::write(&child, b"x").unwrap();

        // 拖入「散文件 + 目录」两个根：只有散文件是单文件根。
        let roots = vec![loose.clone(), nested.clone()];
        let file_roots: HashSet<PathBuf> = roots
            .iter()
            .filter(|root| std::fs::metadata(root).is_ok_and(|m| m.is_file()))
            .cloned()
            .collect();

        assert_eq!(file_roots.len(), 1, "只有散文件算单文件根");
        assert_eq!(auto_mode_for(&loose, &file_roots), ScanMode::Copy);
        assert_eq!(auto_mode_for(&child, &file_roots), ScanMode::Index);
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
            .map(|file| file.path.file_name().unwrap().to_string_lossy().to_string())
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
        let fx = test_db().await;
        let (db, dir) = (fx.db.clone(), fx.dir);
        // 扫描根必须是独立子目录：库文件 `scan.db(-wal/-shm)` 就在 tempdir 里，
        // 准入放开后它们也是「有扩展名的文件」，扫到同一个目录会污染计数。
        let input = dir.path().join("input");
        std::fs::create_dir_all(&input).unwrap();
        let file = input.join("f.png");
        std::fs::write(&file, b"scan").unwrap();

        let registry = ScanRegistry::default();
        let request = ScanRequest {
            paths: vec![input.to_string_lossy().to_string()],
            ..ScanRequest::default()
        };
        let config = Arc::new(crate::config::ServerConfig {
            data_dir: dir.path().to_path_buf(),
            db_path: dir.path().join("scan.db"),
            ..crate::config::ServerConfig::default()
        });
        let events = analysis::event_channel();
        let notifications = Arc::new(crate::assets::notifications::NotificationHub::new(
            events.clone(),
        ));
        let scan_id = start_scan(
            &registry,
            db.clone(),
            fx.global.clone(),
            fx.library_id.clone(),
            config,
            events,
            notifications,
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
