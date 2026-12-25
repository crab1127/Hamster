//! 文件夹监控：watch_roots → notify → 去抖 → 复用 [`scanner::process_file`]。
//!
//! 设计要点（对应 D-035 ~ D-038）：
//! - **不重扫**：一次保存会触发多个事件，攒够静默窗口后只处理受影响的那几个文件；
//! - **不阻塞 notify 线程**：回调里只做 `try_send`，队列满就丢（去抖窗口内丢几个不影响结果）；
//! - **稳定性检查**：复制大文件会持续 Modify，两次 `metadata` 一致才敢入库；
//! - **按文件系统现状判定增删**：事件类型只用来“唤醒”，处理时文件还在就是新增/更新，
//!   不在了就是删除——这样 `Remove+Create` 的重命名/覆盖顺序怎么来都不会错；
//! - **单 consumer 串行**：同一路径不会被并发入库。

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

use hdm_api_contract::{
    CreateWatchRootRequest, CreateWatchRootResponse, RenameWatchFolderRequest,
    RenameWatchFolderResponse, WatchChangeKind, WatchRootCreateOutcome, WatchRootDTO,
};
use notify::{event::ModifyKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tokio::{
    sync::{broadcast, mpsc, Mutex},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    config::ServerConfig,
    db::Db,
    error::ApiError,
    utils::{self, path as path_utils},
};

use super::{
    db as asset_db,
    events::{SseEvent, WatchChangedPayload},
    scan_filter::{CompiledFilter, ScanFilter},
    scanner,
};

/// 最后一次事件之后静默多久才处理。
pub const DEBOUNCE_QUIET: Duration = Duration::from_secs(2);
/// 同一路径从首个事件起最多等这么久就强制处理，避免持续写入的文件永远不进库。
pub const DEBOUNCE_MAX_WAIT: Duration = Duration::from_secs(5);
/// 稳定性检查间隔：间隔 500ms 的两次 `metadata` 一致才算写完。
pub const STABILITY_INTERVAL: Duration = Duration::from_millis(500);
/// 稳定性重试上限（约 60 次 × 2s 静默 ≈ 2 分钟），超过就放弃并告警。
const MAX_STABILITY_ATTEMPTS: u32 = 60;
/// 事件通道容量。满了丢弃并告警，绝不阻塞 notify 回调。
const EVENT_CHANNEL_CAPACITY: usize = 1024;
/// 没有待处理项时 consumer 的兜底唤醒间隔（正常靠 `recv` 唤醒）。
const IDLE_TICK: Duration = Duration::from_secs(5);
/// 停止时等 consumer 退出的上限。
const STOP_TIMEOUT: Duration = Duration::from_secs(5);

/// 待处理项：按路径聚合，记录首末事件时间与已重试次数。
#[derive(Debug, Clone, Copy)]
struct Pending {
    first_seen: Instant,
    last_seen: Instant,
    stability_attempts: u32,
}

/// 事件去抖器。纯内存、纯时间计算，便于单测（时间由调用方传入）。
#[derive(Debug, Default)]
struct Debouncer {
    pending: HashMap<PathBuf, Pending>,
}

impl Debouncer {
    fn push(&mut self, path: PathBuf, now: Instant) {
        self.pending
            .entry(path)
            .and_modify(|pending| pending.last_seen = now)
            .or_insert(Pending {
                first_seen: now,
                last_seen: now,
                stability_attempts: 0,
            });
    }

    /// 取出所有到期的路径，并从队列里移除。
    fn take_due(&mut self, now: Instant) -> Vec<(PathBuf, u32)> {
        let due = self
            .pending
            .iter()
            .filter(|(_, pending)| {
                now.duration_since(pending.last_seen) >= DEBOUNCE_QUIET
                    || now.duration_since(pending.first_seen) >= DEBOUNCE_MAX_WAIT
            })
            .map(|(path, pending)| (path.clone(), pending.stability_attempts))
            .collect::<Vec<_>>();

        for (path, _) in &due {
            self.pending.remove(path);
        }
        due
    }

    /// 稳定性没通过：放回队列，从“现在”重新计时。
    fn retry(&mut self, path: PathBuf, now: Instant, attempts: u32) {
        self.pending.insert(
            path,
            Pending {
                first_seen: now,
                last_seen: now,
                stability_attempts: attempts,
            },
        );
    }

    /// 下一个需要醒来的时刻；队列空时返回 `None`。
    fn next_deadline(&self) -> Option<Instant> {
        self.pending
            .values()
            .map(|pending| {
                (pending.last_seen + DEBOUNCE_QUIET).min(pending.first_seen + DEBOUNCE_MAX_WAIT)
            })
            .min()
    }
}

struct WatcherHandle {
    stop: CancellationToken,
    join: JoinHandle<()>,
    /// 必须持有并显式 drop：watcher 活着才会继续投递事件，
    /// 重启时不 drop 会让同一目录挂两个后端，事件翻倍。
    watcher: Box<dyn Watcher + Send>,
}

/// 监控服务。挂在 [`crate::AppState`] 上，进程内唯一。
pub struct WatchService {
    db: Db,
    global: Db,
    library_id: String,
    config: Arc<ServerConfig>,
    events: broadcast::Sender<SseEvent>,
    /// 导入过滤规则：监控事件与目录扫描共用同一份配置。
    filter: Arc<ScanFilter>,
    handle: Mutex<Option<WatcherHandle>>,
    /// 串行化 restart：并发增删目录时不能出现两个 watcher。
    reload: Mutex<()>,
}

impl WatchService {
    pub fn new(
        db: Db,
        global: Db,
        library_id: String,
        config: Arc<ServerConfig>,
        events: broadcast::Sender<SseEvent>,
        filter: Arc<ScanFilter>,
    ) -> Self {
        Self {
            db,
            global,
            library_id,
            config,
            events,
            filter,
            handle: Mutex::new(None),
            reload: Mutex::new(()),
        }
    }

    /// 读 `watch_roots` 并挂载。没有目录时不创建 watcher（省掉一个空转线程）。
    ///
    /// 调用前应先 [`Self::stop`]；重复调用会覆盖旧 handle（旧 watcher 泄漏）。
    pub async fn start(self: &Arc<Self>) -> anyhow::Result<()> {
        let roots = load_root_specs(&self.db).await?;
        if roots.is_empty() {
            tracing::debug!("没有监控目录，跳过 watcher 启动");
            return Ok(());
        }

        let (tx, rx) = mpsc::channel::<PathBuf>(EVENT_CHANNEL_CAPACITY);
        let mut watcher: RecommendedWatcher =
            notify::recommended_watcher(move |result: notify::Result<Event>| {
                let event = match result {
                    Ok(event) => event,
                    Err(error) => {
                        tracing::warn!(%error, "文件监控后端报错");
                        return;
                    }
                };
                if !is_interesting(&event.kind) {
                    return;
                }
                for path in event.paths {
                    // try_send：满了就丢。回调跑在 watcher 自己的线程上，绝不能在这里等。
                    if tx.try_send(path).is_err() {
                        tracing::warn!("监控事件队列已满，丢弃一个事件");
                    }
                }
            })?;

        for root in &roots {
            let mode = if root.recursive {
                RecursiveMode::Recursive
            } else {
                RecursiveMode::NonRecursive
            };
            let path = Path::new(&root.path);
            if let Err(error) = watcher.watch(path, mode) {
                // 目录可能在添加后被删了；不阻断其它目录，下次 restart 会重试。
                tracing::warn!(path = %path.display(), %error, "挂载监控目录失败");
            }
        }

        // 规则按监控根编译：与目录扫描同一套语义（相对每个根）。
        // 规则改动会在下次 restart / 重启后生效，与 watch_roots 变更保持一致。
        let roots_for_filter: Vec<PathBuf> =
            roots.iter().map(|spec| PathBuf::from(&spec.path)).collect();
        let filter = Arc::new(self.filter.compile(&roots_for_filter));

        let stop = CancellationToken::new();
        let join = tokio::spawn(run_consumer(
            self.db.clone(),
            self.global.clone(),
            self.library_id.clone(),
            self.config.clone(),
            self.events.clone(),
            filter,
            rx,
            stop.clone(),
        ));

        let mut handle = self.handle.lock().await;
        *handle = Some(WatcherHandle {
            stop,
            join,
            watcher: Box::new(watcher),
        });
        tracing::info!(roots = roots.len(), "文件夹监控已启动");
        Ok(())
    }

    /// 停监控：先取消、再 drop watcher（关掉事件源），最后等 consumer 退出。
    pub async fn stop(&self) {
        let handle = self.handle.lock().await.take();
        let Some(handle) = handle else {
            return;
        };

        let WatcherHandle {
            stop,
            join,
            watcher,
        } = handle;
        stop.cancel();
        drop(watcher);

        match tokio::time::timeout(STOP_TIMEOUT, join).await {
            Ok(Ok(())) => tracing::debug!("文件夹监控已停止"),
            Ok(Err(error)) => tracing::warn!(%error, "监控消费任务异常结束"),
            Err(_) => tracing::warn!("等待监控任务退出超时"),
        }
    }

    /// 增删目录后重建 watcher。旧 handle 必须完全退出，否则同一目录会有两个 watcher。
    pub async fn restart(self: &Arc<Self>) -> anyhow::Result<()> {
        let _guard = self.reload.lock().await;
        self.stop().await;
        self.start().await
    }
}

/// 监控根目录的运行参数。
struct RootSpec {
    path: String,
    recursive: bool,
}

async fn load_root_specs(db: &Db) -> anyhow::Result<Vec<RootSpec>> {
    let rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT path, recursive FROM watch_roots ORDER BY created_at")
            .fetch_all(db.pool())
            .await?;
    Ok(rows
        .into_iter()
        .map(|(path, recursive)| RootSpec {
            path,
            recursive: recursive != 0,
        })
        .collect())
}

async fn run_consumer(
    db: Db,
    global: Db,
    library_id: String,
    config: Arc<ServerConfig>,
    events: broadcast::Sender<SseEvent>,
    filter: Arc<CompiledFilter>,
    mut rx: mpsc::Receiver<PathBuf>,
    stop: CancellationToken,
) {
    let mut debouncer = Debouncer::default();

    loop {
        let wait = debouncer
            .next_deadline()
            .map(|deadline| {
                deadline
                    .saturating_duration_since(Instant::now())
                    .min(IDLE_TICK)
            })
            .unwrap_or(IDLE_TICK);

        tokio::select! {
            _ = stop.cancelled() => break,
            incoming = rx.recv() => match incoming {
                Some(path) => debouncer.push(path, Instant::now()),
                // watcher 已 drop，不会再有事件
                None => break,
            },
            _ = tokio::time::sleep(wait) => {}
        }

        for (path, attempts) in debouncer.take_due(Instant::now()) {
            if let Some(next_attempt) = handle_path(
                &db,
                &global,
                &library_id,
                &config,
                &events,
                &filter,
                &path,
                attempts,
            )
            .await
            {
                debouncer.retry(path, Instant::now(), next_attempt);
            }
        }
    }

    tracing::debug!("文件夹监控消费任务已退出");
}

/// 处理单个路径。返回 `Some(n)` 表示文件还在变化，需要再等一轮（`n` 为累计重试次数）。
async fn handle_path(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &ServerConfig,
    events: &broadcast::Sender<SseEvent>,
    filter: &CompiledFilter,
    path: &Path,
    attempts: u32,
) -> Option<u32> {
    if !is_watchable(path, config, filter) {
        return None;
    }

    let metadata = match tokio::fs::metadata(path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // 删除：磁盘上已经没了，只软删记录，不碰文件。
            // 只在 NotFound 时判定删除，权限错误等瞬时问题不会误删记录。
            let normalized = path_utils::normalize_for_db(path);
            match asset_db::soft_delete_by_path(db, global, library_id, &normalized).await {
                Ok(Some(_)) => emit(events, path, WatchChangeKind::Removed),
                Ok(None) => {}
                Err(error) => tracing::warn!(
                    path = %path.display(),
                    error = %format!("{error:#}"),
                    "监控删除素材失败"
                ),
            }
            return None;
        }
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "读取文件元数据失败");
            return None;
        }
    };

    if !metadata.is_file() {
        return None;
    }
    if metadata.len() > scanner::max_file_size() {
        tracing::warn!(
            path = %path.display(),
            size = metadata.len(),
            limit = scanner::max_file_size(),
            "文件超过单文件上限，跳过"
        );
        return None;
    }

    if !is_stable(path).await {
        if attempts >= MAX_STABILITY_ATTEMPTS {
            tracing::warn!(
                path = %path.display(),
                attempts,
                "文件持续变化，放弃本轮处理"
            );
            return None;
        }
        return Some(attempts + 1);
    }

    match scanner::process_file(db, global, library_id, path).await {
        Ok(scanner::ProcessOutcome::Inserted) => {
            emit(events, path, WatchChangeKind::Created);
        }
        Ok(scanner::ProcessOutcome::Updated | scanner::ProcessOutcome::Merged) => {
            emit(events, path, WatchChangeKind::Updated);
        }
        // 副本 / 内容没变 / 跳过：库里的东西没变，不用通知前端。
        Ok(_) => {}
        Err(error) => tracing::warn!(
            path = %path.display(),
            error = %format!("{error:#}"),
            "监控入库失败"
        ),
    }
    None
}

/// 只关心增 / 改 / 删；`Access`、`Modify(Metadata)`（改属性）一律忽略。
fn is_interesting(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(_)
            | EventKind::Remove(_)
            | EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Name(_) | ModifyKind::Any)
    )
}

/// 事件过滤：数据目录自激、内置忽略、导入规则、无扩展名都在这里挡掉。
///
/// 准入是 default-allow，与扫描共用同一套规则；唯一还在代码里的硬判定是
/// 「没有扩展名」。
fn is_watchable(path: &Path, config: &ServerConfig, filter: &CompiledFilter) -> bool {
    if path_utils::is_within_root(path, &config.data_dir) {
        return false;
    }
    if scanner::is_builtin_ignored(path) {
        return false;
    }
    // 监控事件都是文件路径；目录事件会在后续 `metadata.is_file()` 处被丢掉。
    if filter.is_ignored(path, false) {
        return false;
    }
    scanner::is_admissible(path)
}

#[derive(Debug, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
}

async fn file_stamp(path: &Path) -> Option<FileStamp> {
    let metadata = tokio::fs::metadata(path).await.ok()?;
    if !metadata.is_file() {
        return None;
    }
    Some(FileStamp {
        len: metadata.len(),
        modified: metadata.modified().ok(),
    })
}

/// 间隔 [`STABILITY_INTERVAL`] 的两次快照一致才算写完，避免把复制中的半文件入库。
async fn is_stable(path: &Path) -> bool {
    let Some(before) = file_stamp(path).await else {
        return false;
    };
    tokio::time::sleep(STABILITY_INTERVAL).await;
    file_stamp(path).await.as_ref() == Some(&before)
}

/// 推 `watch://changed`。没有 SSE 订阅者时 `send` 会失败，这属于正常情况。
fn emit(events: &broadcast::Sender<SseEvent>, path: &Path, kind: WatchChangeKind) {
    let payload = WatchChangedPayload {
        path: path_utils::normalize_for_db(path),
        kind,
    };
    if let Err(error) = events.send(SseEvent::WatchChanged(payload)) {
        tracing::debug!(%error, "没有 SSE 订阅者，跳过 watch 事件");
    }
}

// ============ watch_roots CRUD ============

pub async fn list_roots(db: &Db) -> anyhow::Result<Vec<WatchRootDTO>> {
    let rows: Vec<(String, String, i64, String)> = sqlx::query_as(
        "SELECT id, path, recursive, created_at FROM watch_roots ORDER BY created_at",
    )
    .fetch_all(db.pool())
    .await?;

    Ok(rows.into_iter().map(watch_root_dto).collect())
}

fn watch_root_dto(row: (String, String, i64, String)) -> WatchRootDTO {
    let (id, path, recursive, created_at) = row;
    WatchRootDTO {
        id,
        path,
        recursive: recursive != 0,
        created_at,
    }
}

/// 侧栏懒展开：用已入库 `file_path` 聚合某前缀下的下一级子目录（不扫磁盘）。
pub async fn list_subfolders(
    db: &Db,
    root_id: &str,
    rel: Option<&str>,
) -> Result<Vec<hdm_api_contract::WatchSubfolderDTO>, ApiError> {
    let root: Option<(String,)> = sqlx::query_as("SELECT path FROM watch_roots WHERE id = ?")
        .bind(root_id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    let Some((root_path,)) = root else {
        return Err(ApiError::InvalidRequest("监控目录不存在".to_string()));
    };

    let base = match rel.map(str::trim).filter(|value| !value.is_empty()) {
        Some(rel) => {
            let mut joined = PathBuf::from(&root_path);
            for segment in rel.split(['/', '\\']) {
                if segment.is_empty() || segment == "." {
                    continue;
                }
                if segment == ".." {
                    return Err(ApiError::InvalidRequest("相对路径不能包含 ..".to_string()));
                }
                joined.push(segment);
            }
            path_utils::normalize_for_db(&joined)
        }
        None => root_path,
    };
    let prefix = with_dir_trailing_sep(&base);
    let sep = if prefix.contains('\\') { '\\' } else { '/' };
    let like = format!("{}%", escape_like_literal(&prefix));

    let paths: Vec<(String,)> = sqlx::query_as(
        "SELECT file_path FROM assets \
         WHERE deleted_at IS NULL AND file_path LIKE ? ESCAPE '\\' \
         LIMIT 10000",
    )
    .bind(&like)
    .fetch_all(db.pool())
    .await
    .map_err(anyhow::Error::from)?;

    use std::collections::BTreeMap;
    let mut counts: BTreeMap<String, i64> = BTreeMap::new();
    for (file_path,) in paths {
        let Some(rest) = file_path.strip_prefix(&prefix) else {
            continue;
        };
        let Some(segment) = rest.split(sep).next().filter(|part| !part.is_empty()) else {
            continue;
        };
        // 只统计“下一段是目录”的路径：rest 里还必须再有一层分隔符，或该段不是最终文件名。
        // 更简单：若 rest 含 sep，则第一段是子目录名。
        if !rest.contains(sep) {
            continue;
        }
        *counts.entry(segment.to_string()).or_insert(0) += 1;
    }

    Ok(counts
        .into_iter()
        .map(|(name, asset_count)| {
            let child = path_utils::normalize_for_db(&Path::new(&base).join(&name));
            hdm_api_contract::WatchSubfolderDTO {
                name,
                path_prefix: child,
                asset_count,
            }
        })
        .collect())
}

fn with_dir_trailing_sep(path: &str) -> String {
    if path.ends_with('\\') || path.ends_with('/') {
        return path.to_string();
    }
    let sep = if path.contains('\\') { '\\' } else { '/' };
    format!("{path}{sep}")
}

fn escape_like_literal(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// 添加监控目录：校验路径 → 与已有根合并 → 落库 → 重启 watcher。
///
/// 监控根集合始终维护为「互不包含的极大根」，因此结果不依赖添加顺序：
/// - 先加子再加父：父目录自动吸收（替换）已有子根，返回 `replaced`；
/// - 先加父再加子：已有祖先根覆盖新路径，幂等返回 `already_covered`；
/// - 完全相同：幂等返回 `already_added`；
/// - 互不重叠：直接新增，返回 `added`。
///
/// 判定与写入在同一把写锁内完成，避免并发添加看到过期的根集合。
/// watcher 启动失败时回滚：删掉新根并恢复被吸收的子根——接口说成功就必须真的在监控。
pub async fn add_root(
    service: &Arc<WatchService>,
    request: CreateWatchRootRequest,
) -> Result<CreateWatchRootResponse, ApiError> {
    let raw = request.path.trim();
    if raw.is_empty() {
        return Err(ApiError::InvalidPath("路径不能为空".to_string()));
    }

    let canonical = std::fs::canonicalize(raw).map_err(|error| {
        tracing::warn!(path = raw, %error, "监控目录不可访问");
        ApiError::InvalidPath(format!("目录不存在或不可访问: {raw}"))
    })?;
    if !canonical.is_dir() {
        return Err(ApiError::InvalidPath(format!("不是目录: {raw}")));
    }
    if path_utils::is_within_root(&canonical, &service.config.data_dir) {
        return Err(ApiError::InvalidPath(
            "不能监控数据目录（缩略图写入会自我触发）".to_string(),
        ));
    }

    let path = path_utils::normalize_for_db(&canonical);
    let recursive = request.recursive.unwrap_or(true);
    let id = Uuid::now_v7().to_string();
    let created_at = utils::now_rfc3339();

    let (response, replaced_rows) = service
        .db
        .write({
            let path = path.clone();
            let id = id.clone();
            let created_at = created_at.clone();
            move |pool| async move {
                let rows: Vec<(String, String, i64, String)> = sqlx::query_as(
                    "SELECT id, path, recursive, created_at FROM watch_roots ORDER BY created_at",
                )
                .fetch_all(&pool)
                .await?;

                let mut coverer: Option<WatchRootDTO> = None;
                let mut descendants: Vec<WatchRootDTO> = Vec::new();
                for row in rows {
                    let dto = watch_root_dto(row);
                    if dto.path == path {
                        coverer = Some(dto);
                        break;
                    }
                    // is_path_within(outer, inner) 表示 inner 位于 outer 之内。
                    if path_utils::is_path_within(&path, &dto.path) {
                        descendants.push(dto);
                    } else if path_utils::is_path_within(&dto.path, &path) {
                        coverer = Some(dto);
                    }
                }

                // 极大根集合下，祖先覆盖与后代集合不会同时非空。
                if let Some(existing) = coverer {
                    let outcome = if existing.path == path {
                        WatchRootCreateOutcome::AlreadyAdded
                    } else {
                        WatchRootCreateOutcome::AlreadyCovered
                    };
                    return Ok((
                        CreateWatchRootResponse {
                            root: existing,
                            outcome,
                            replaced_roots: Vec::new(),
                        },
                        Vec::new(),
                    ));
                }

                let outcome = if descendants.is_empty() {
                    WatchRootCreateOutcome::Added
                } else {
                    WatchRootCreateOutcome::Replaced
                };

                let mut tx = pool.begin().await?;
                for old in &descendants {
                    sqlx::query("DELETE FROM watch_roots WHERE id = ?")
                        .bind(&old.id)
                        .execute(&mut *tx)
                        .await?;
                }
                sqlx::query(
                    "INSERT INTO watch_roots (id, path, recursive, created_at) VALUES (?, ?, ?, ?)",
                )
                .bind(&id)
                .bind(&path)
                .bind(if recursive { 1_i64 } else { 0_i64 })
                .bind(&created_at)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;

                Ok((
                    CreateWatchRootResponse {
                        root: WatchRootDTO {
                            id,
                            path,
                            recursive,
                            created_at,
                        },
                        outcome,
                        replaced_roots: descendants.clone(),
                    },
                    descendants,
                ))
            }
        })
        .await
        .map_err(map_insert_error)?;

    if matches!(
        response.outcome,
        WatchRootCreateOutcome::AlreadyAdded | WatchRootCreateOutcome::AlreadyCovered
    ) {
        return Ok(response);
    }

    if let Err(error) = service.restart().await {
        // 记录留着但没挂上监控，等于接口撒谎：删新根、恢复被吸收的子根。
        let rollback_id = response.root.id.clone();
        let restore = replaced_rows;
        let _ = service
            .db
            .write(move |pool| async move {
                let mut tx = pool.begin().await?;
                sqlx::query("DELETE FROM watch_roots WHERE id = ?")
                    .bind(&rollback_id)
                    .execute(&mut *tx)
                    .await?;
                for old in restore {
                    sqlx::query(
                        "INSERT INTO watch_roots (id, path, recursive, created_at) VALUES (?, ?, ?, ?)",
                    )
                    .bind(&old.id)
                    .bind(&old.path)
                    .bind(if old.recursive { 1_i64 } else { 0_i64 })
                    .bind(&old.created_at)
                    .execute(&mut *tx)
                    .await?;
                }
                tx.commit().await?;
                Ok(())
            })
            .await;
        return Err(ApiError::Internal(
            error.context(format!("监控目录已保存但 watcher 启动失败: {}", response.root.path)),
        ));
    }

    Ok(response)
}

/// 删除监控目录：只停监控，不动已入库素材。幂等，id 不存在也返回 204。
pub async fn remove_root(service: &Arc<WatchService>, id: &str) -> Result<(), ApiError> {
    let id = id.to_string();
    service
        .db
        .write(move |pool| async move {
            sqlx::query("DELETE FROM watch_roots WHERE id = ?")
                .bind(&id)
                .execute(&pool)
                .await?;
            Ok(())
        })
        .await?;

    if let Err(error) = service.restart().await {
        // 记录已删，重启失败只影响其它目录的挂载状态，下次启动会恢复。
        tracing::warn!(error = %format!("{error:#}"), "删除监控目录后重启 watcher 失败");
    }
    Ok(())
}

/// 校验单个目录名，避免路径分隔符、`..` 与 Windows 保留名落到磁盘操作里。
fn validate_folder_name(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(ApiError::InvalidRequest("文件夹名称不能为空且不能超过 120 字符".to_string()));
    }
    if name.contains(['/', '\\', '\0']) || name == "." || name == ".." {
        return Err(ApiError::InvalidPath("文件夹名称不能包含路径分隔符".to_string()));
    }
    let upper = name.to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or("");
    if matches!(
        stem,
        "CON" | "PRN" | "AUX" | "NUL" | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6"
            | "COM7" | "COM8" | "COM9" | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6"
            | "LPT7" | "LPT8" | "LPT9"
    ) {
        return Err(ApiError::InvalidPath("不能使用系统保留名称".to_string()));
    }
    Ok(name.to_string())
}

/// 把请求里的相对子路径解析成安全的 PathBuf（拒绝 `..` 逃逸）。
fn parse_relative_subfolder(rel: Option<&str>) -> Result<PathBuf, ApiError> {
    let mut out = PathBuf::new();
    for segment in rel.unwrap_or("").split(['/', '\\']) {
        let segment = segment.trim();
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." || segment.contains('\0') {
            return Err(ApiError::InvalidPath("相对路径不能包含 ..".to_string()));
        }
        out.push(segment);
    }
    Ok(out)
}

/// 重命名监控根或其下的磁盘子目录：真改磁盘目录名，并同步 watch_roots / assets 路径与 watcher。
pub async fn rename_folder(
    service: &Arc<WatchService>,
    root_id: &str,
    request: RenameWatchFolderRequest,
) -> Result<RenameWatchFolderResponse, ApiError> {
    let new_name = validate_folder_name(&request.new_name)?;
    let rel = parse_relative_subfolder(request.rel.as_deref())?;
    let is_root = rel.as_os_str().is_empty();

    let root: Option<(String,)> = sqlx::query_as("SELECT path FROM watch_roots WHERE id = ?")
        .bind(root_id)
        .fetch_optional(service.db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    let Some((root_path,)) = root else {
        return Err(ApiError::InvalidRequest("监控目录不存在".to_string()));
    };

    let old_dir = if is_root {
        PathBuf::from(&root_path)
    } else {
        PathBuf::from(&root_path).join(&rel)
    };
    let old_dir = path_utils::normalize_for_db(&old_dir);
    let old_fs = PathBuf::from(&old_dir);
    if !std::fs::symlink_metadata(&old_fs)
        .map(|meta| meta.is_dir())
        .unwrap_or(false)
    {
        return Err(ApiError::InvalidPath(format!("目录不存在或不可访问: {old_dir}")));
    }

    let parent = old_fs
        .parent()
        .ok_or_else(|| ApiError::InvalidPath("无法定位父目录".to_string()))?;
    let new_fs = parent.join(&new_name);
    let new_dir = path_utils::normalize_for_db(&new_fs);
    if path_utils::is_path_within(&old_dir, &new_dir)
        && path_utils::is_path_within(&new_dir, &old_dir)
    {
        // 大小写不同但指向同一目录（Windows 常见）：无需改动。
        return Ok(RenameWatchFolderResponse {
            name: new_name,
            path: old_dir,
        });
    }
    if new_fs.symlink_metadata().is_ok() {
        return Err(ApiError::Conflict(format!("目标目录已存在: {new_dir}")));
    }

    // 目标不能落进数据目录，且与其它监控根不能构成父子覆盖（与 add_root 一致）。
    if path_utils::is_within_root(&new_fs, &service.config.data_dir) {
        return Err(ApiError::InvalidPath(
            "不能监控数据目录（缩略图写入会自我触发）".to_string(),
        ));
    }
    let roots: Vec<(String, String)> =
        sqlx::query_as("SELECT id, path FROM watch_roots")
            .fetch_all(service.db.pool())
            .await
            .map_err(anyhow::Error::from)?;
    for (other_id, other_path) in roots {
        if other_id == root_id {
            continue;
        }
        if path_utils::is_path_within(&other_path, &new_dir)
            || path_utils::is_path_within(&new_dir, &other_path)
        {
            return Err(ApiError::WatchRootOverlap {
                detail: format!("目录已被其它监控根「{other_path}」覆盖"),
            });
        }
    }

    // 磁盘上先改名，失败（被占用 / 权限不足）时数据库保持原状。
    std::fs::rename(&old_fs, &new_fs).map_err(|error| {
        tracing::warn!(old = old_dir, new = new_dir, %error, "重命名磁盘目录失败");
        ApiError::Conflict(format!("目录重命名失败（可能被占用）: {error}"))
    })?;

    let root_id_owned = root_id.to_string();
    let new_root = new_dir.clone();
    let db_result: Result<(), anyhow::Error> = async {
        if is_root {
            service
                .db
                .write(move |pool| async move {
                    sqlx::query("UPDATE watch_roots SET path = ? WHERE id = ?")
                        .bind(&new_root)
                        .bind(&root_id_owned)
                        .execute(&pool)
                        .await?;
                    Ok(())
                })
                .await?;
        }
        // 同步所有指向旧目录的绝对路径（素材、缩略图、字幕侧车）。
        asset_db::rebase_library_paths(
            &service.db,
            old_dir.trim_end_matches(['/', '\\']),
            new_dir.trim_end_matches(['/', '\\']),
        )
        .await?;
        Ok(())
    }
    .await;

    if let Err(error) = db_result {
        // 数据库写失败时把磁盘目录名改回去，避免出现「磁盘已改、库里还是旧路径」。
        let _ = std::fs::rename(&new_fs, &old_fs);
        return Err(ApiError::Internal(error.context("重命名目录后同步路径失败")));
    }

    if let Err(error) = service.restart().await {
        tracing::warn!(error = %format!("{error:#}"), "重命名目录后重启 watcher 失败");
    }

    Ok(RenameWatchFolderResponse {
        name: new_name,
        path: new_dir,
    })
}

fn map_insert_error(error: anyhow::Error) -> ApiError {
    match error.downcast_ref::<sqlx::Error>() {
        Some(sql_error) if is_unique_violation(sql_error) => ApiError::DuplicateWatchRoot,
        _ => ApiError::Internal(error),
    }
}

fn is_unique_violation(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(database) if database.is_unique_violation())
}

#[cfg(test)]
mod tests {
    use sqlx::SqlitePool;

    use super::*;
    use crate::assets::search;

    struct Fixture {
        db: Db,
        global: Db,
        library_id: String,
        config: Arc<ServerConfig>,
        events: broadcast::Sender<SseEvent>,
        dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let fx = crate::test_support::dual_db().await;
        // 监控测的是「库外真实文件夹」：把临时根当监控区，库根走 dual_db 的 lib。
        let (events, _) = broadcast::channel(16);
        Fixture {
            db: fx.library,
            global: fx.global,
            library_id: fx.library_id,
            config: fx.config,
            events,
            dir: fx.dir,
        }
    }

    fn service(fixture: &Fixture) -> Arc<WatchService> {
        Arc::new(WatchService::new(
            fixture.db.clone(),
            fixture.global.clone(),
            fixture.library_id.clone(),
            fixture.config.clone(),
            fixture.events.clone(),
            Arc::new(ScanFilter::new(&fixture.config.data_dir)),
        ))
    }

    async fn insert_asset(db: &Db, path: &Path) -> String {
        let id = Uuid::now_v7().to_string();
        let now = utils::now_rfc3339();
        sqlx::query(
            "INSERT INTO assets (id, file_path, file_name, extension, file_size, usage_status,
                                 created_at, updated_at)
             VALUES (?, ?, ?, 'png', 10, 0, ?, ?)",
        )
        .bind(&id)
        .bind(path_utils::normalize_for_db(path))
        .bind(path.file_name().unwrap().to_string_lossy().to_string())
        .bind(&now)
        .bind(&now)
        .execute(db.pool())
        .await
        .unwrap();
        search::reindex_asset(db, &id).await.unwrap();
        id
    }

    async fn insert_thumbnail(db: &Db, asset_id: &str, path: &Path) {
        // 迭代 46：缩略图内联进 assets 单张。
        sqlx::query(
            "UPDATE assets SET thumbnail_path = ?, thumbnail_width = 1, thumbnail_height = 1 WHERE id = ?",
        )
        .bind(path.to_string_lossy().to_string())
        .bind(asset_id)
        .execute(db.pool())
        .await
        .unwrap();
    }

    async fn count(pool: &SqlitePool, sql: &str) -> i64 {
        sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
    }

    #[test]
    fn burst_of_events_is_merged_into_one() {
        let mut debouncer = Debouncer::default();
        let base = Instant::now();
        let path = PathBuf::from("D:/media/a.png");

        for index in 0..5 {
            debouncer.push(path.clone(), base + Duration::from_millis(index * 100));
        }
        assert!(debouncer
            .take_due(base + Duration::from_millis(1900))
            .is_empty());

        let due = debouncer.take_due(base + Duration::from_millis(2500));
        assert_eq!(due, vec![(path, 0)], "5 个事件应只处理 1 次");
        assert!(debouncer.take_due(base + Duration::from_secs(3)).is_empty());
    }

    #[test]
    fn continuous_events_still_flush_at_max_wait() {
        let mut debouncer = Debouncer::default();
        let base = Instant::now();
        let path = PathBuf::from("D:/media/b.png");

        // 每 400ms 一个事件，静默窗口永远不到，但 5s 上限到了。
        for index in 0..12 {
            debouncer.push(path.clone(), base + Duration::from_millis(index * 400));
        }
        assert!(debouncer
            .take_due(base + Duration::from_millis(4000))
            .is_empty());

        let due = debouncer.take_due(base + Duration::from_millis(5001));
        assert_eq!(due.len(), 1, "到达最大等待时间必须强制 flush");
        assert_eq!(due[0].1, 0);
    }

    #[test]
    fn retry_keeps_attempt_count_and_postpones() {
        let mut debouncer = Debouncer::default();
        let base = Instant::now();
        let path = PathBuf::from("D:/media/c.png");

        debouncer.push(path.clone(), base);
        let due = debouncer.take_due(base + DEBOUNCE_QUIET);
        assert_eq!(due, vec![(path.clone(), 0)]);

        debouncer.retry(path.clone(), base + DEBOUNCE_QUIET, 1);
        assert!(debouncer
            .take_due(base + DEBOUNCE_QUIET + Duration::from_millis(500))
            .is_empty());
        let due = debouncer.take_due(base + Duration::from_secs(4));
        assert_eq!(due, vec![(path, 1)]);
    }

    #[test]
    fn next_deadline_tracks_quiet_window() {
        let mut debouncer = Debouncer::default();
        assert!(debouncer.next_deadline().is_none());

        let base = Instant::now();
        debouncer.push(PathBuf::from("a.png"), base);
        assert_eq!(debouncer.next_deadline(), Some(base + DEBOUNCE_QUIET));
    }

    #[test]
    fn only_mutation_events_are_interesting() {
        use notify::event::{CreateKind, DataChange, RemoveKind};

        assert!(is_interesting(&EventKind::Create(CreateKind::File)));
        assert!(is_interesting(&EventKind::Remove(RemoveKind::File)));
        assert!(is_interesting(&EventKind::Modify(ModifyKind::Data(
            DataChange::Any
        ))));
        assert!(is_interesting(&EventKind::Modify(ModifyKind::Name(
            notify::event::RenameMode::Both
        ))));
        assert!(!is_interesting(&EventKind::Access(
            notify::event::AccessKind::Read
        )));
        assert!(!is_interesting(&EventKind::Modify(ModifyKind::Metadata(
            notify::event::MetadataKind::Any
        ))));
    }

    #[test]
    fn data_dir_and_extensionless_files_are_filtered() {
        let dir = tempfile::tempdir().unwrap();
        let config = ServerConfig {
            data_dir: dir.path().join("data"),
            ..ServerConfig::default()
        };
        std::fs::create_dir_all(config.data_dir.join("thumbnails")).unwrap();
        std::fs::write(config.data_dir.join("thumbnails/a_small.webp"), b"x").unwrap();

        assert!(!is_watchable(
            &config.data_dir.join("thumbnails/a_small.webp"),
            &config,
            &CompiledFilter::empty()
        ));
        // 准入是 default-allow：`.exe` 在代码层不拦，收不收由默认规则文件决定
        // （这里用的是空过滤器，等价于用户清空了规则）。
        assert!(is_watchable(
            &dir.path().join("tool.exe"),
            &config,
            &CompiledFilter::empty()
        ));
        // 没有扩展名的文件在代码层直接拒：gitignore 语法表达不了这个条件。
        assert!(!is_watchable(
            &dir.path().join("no_extension"),
            &config,
            &CompiledFilter::empty()
        ));
        assert!(!is_watchable(
            &dir.path().join(".hidden.png"),
            &config,
            &CompiledFilter::empty()
        ));
        assert!(is_watchable(
            &dir.path().join("IMG_0001.png"),
            &config,
            &CompiledFilter::empty()
        ));
    }

    /// 用户规则同样作用于监控事件：被排除目录里的文件不该入库。
    #[test]
    fn user_rule_filters_watch_events() {
        let dir = tempfile::tempdir().unwrap();
        let config = ServerConfig {
            data_dir: dir.path().join("data"),
            ..ServerConfig::default()
        };
        let filter = CompiledFilter::compile("node_modules/\n", &[dir.path().to_path_buf()]);

        assert!(!is_watchable(
            &dir.path().join("node_modules/pkg/logo.png"),
            &config,
            &filter
        ));
        assert!(is_watchable(
            &dir.path().join("photos/logo.png"),
            &config,
            &filter
        ));
    }

    #[tokio::test]
    async fn growing_file_is_not_stable() {
        use std::io::Write;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("growing.png");
        std::fs::write(&file, b"a").unwrap();

        let writer_path = file.clone();
        let writer = tokio::spawn(async move {
            for _ in 0..12 {
                tokio::time::sleep(Duration::from_millis(40)).await;
                let mut handle = std::fs::OpenOptions::new()
                    .append(true)
                    .open(&writer_path)
                    .unwrap();
                handle.write_all(b"more").unwrap();
            }
        });

        assert!(!is_stable(&file).await, "持续写入的文件不能被判定稳定");
        writer.await.unwrap();

        // 写完之后静置，快照一致。
        assert!(is_stable(&file).await);
    }

    #[tokio::test]
    async fn removed_file_is_soft_deleted_with_fts_and_thumbnail() {
        let fx = fixture().await;
        let file = fx.dir.path().join("gone.png");
        std::fs::write(&file, b"png").unwrap();
        let asset_id = insert_asset(&fx.db, &file).await;
        let thumbnail = fx.config.thumbnails_dir().join("gone_small.webp");
        std::fs::create_dir_all(fx.config.thumbnails_dir()).unwrap();
        std::fs::write(&thumbnail, b"webp").unwrap();
        insert_thumbnail(&fx.db, &asset_id, &thumbnail).await;

        // 磁盘上删掉，模拟 watcher 收到的删除事件。
        std::fs::remove_file(&file).unwrap();
        let outcome = handle_path(
            &fx.db,
            &fx.global,
            &fx.library_id,
            &fx.config,
            &fx.events,
            &CompiledFilter::empty(),
            &file,
            0,
        )
        .await;
        assert!(outcome.is_none());

        let deleted_at: Option<String> =
            sqlx::query_scalar("SELECT deleted_at FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert!(deleted_at.is_some(), "应软删而不是物理删除记录");
        assert_eq!(
            count(fx.db.pool(), "SELECT COUNT(*) FROM assets_fts").await,
            0
        );
        let thumb_path: Option<String> =
            sqlx::query_scalar("SELECT thumbnail_path FROM assets WHERE id = ?")
                .bind(&asset_id)
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert!(thumb_path.is_none(), "软删后缩略图路径应清空");
        assert!(!thumbnail.exists(), "缩略图文件也要清掉");
    }

    #[tokio::test]
    async fn duplicate_remove_event_is_noop() {
        let fx = fixture().await;
        let file = fx.dir.path().join("never-inserted.png");
        let outcome = handle_path(
            &fx.db,
            &fx.global,
            &fx.library_id,
            &fx.config,
            &fx.events,
            &CompiledFilter::empty(),
            &file,
            0,
        )
        .await;
        assert!(outcome.is_none());
        assert_eq!(count(fx.db.pool(), "SELECT COUNT(*) FROM assets").await, 0);
    }

    #[tokio::test]
    async fn file_in_data_dir_is_ignored() {
        let fx = fixture().await;
        let file = fx.config.thumbnails_dir().join("self.png");
        std::fs::create_dir_all(fx.config.thumbnails_dir()).unwrap();
        std::fs::write(&file, b"png").unwrap();

        let outcome = handle_path(
            &fx.db,
            &fx.global,
            &fx.library_id,
            &fx.config,
            &fx.events,
            &CompiledFilter::empty(),
            &file,
            0,
        )
        .await;
        assert!(outcome.is_none());
        assert_eq!(
            count(fx.db.pool(), "SELECT COUNT(*) FROM assets").await,
            0,
            "数据目录内的文件不能入库，否则缩略图会自激"
        );
    }

    #[tokio::test]
    async fn new_file_is_processed_and_emits_event() {
        let fx = fixture().await;
        let mut receiver = fx.events.subscribe();
        let file = fx.dir.path().join("fresh.png");
        std::fs::write(&file, b"png-bytes").unwrap();

        let outcome = handle_path(
            &fx.db,
            &fx.global,
            &fx.library_id,
            &fx.config,
            &fx.events,
            &CompiledFilter::empty(),
            &file,
            0,
        )
        .await;
        assert!(outcome.is_none());
        assert_eq!(
            count(fx.db.pool(), "SELECT COUNT(*) FROM assets").await,
            1,
            "监控应复用 scanner::process_file 直接入库"
        );

        let event = receiver.try_recv().expect("应推送 watch://changed");
        assert_eq!(event.name(), hdm_api_contract::WATCH_CHANGED_EVENT);
        assert!(event.data_json().contains("created"));
    }

    #[tokio::test]
    async fn add_root_validates_persists_and_rejects_duplicates() {
        let fx = fixture().await;
        let service = service(&fx);
        let watched = fx.dir.path().join("media");
        std::fs::create_dir_all(&watched).unwrap();

        let dto = add_root(
            &service,
            CreateWatchRootRequest {
                path: watched.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(dto.outcome, WatchRootCreateOutcome::Added);
        assert!(dto.root.recursive, "缺省递归");
        assert_eq!(dto.root.path, path_utils::normalize_for_db(&watched));

        let roots = list_roots(&fx.db).await.unwrap();
        assert_eq!(roots.len(), 1);

        let duplicate = add_root(
            &service,
            CreateWatchRootRequest {
                path: watched.to_string_lossy().to_string(),
                recursive: Some(false),
            },
        )
        .await
        .unwrap();
        assert_eq!(duplicate.outcome, WatchRootCreateOutcome::AlreadyAdded);
        assert_eq!(duplicate.root.path, dto.root.path);

        let missing = add_root(
            &service,
            CreateWatchRootRequest {
                path: fx.dir.path().join("nope").to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(missing, ApiError::InvalidPath(_)));

        let data_dir = add_root(
            &service,
            CreateWatchRootRequest {
                path: fx.config.data_dir.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(data_dir, ApiError::InvalidPath(_)));

        service.stop().await;
    }

    #[tokio::test]
    async fn add_root_parent_absorbs_existing_child_roots() {
        let fx = fixture().await;
        let service = service(&fx);
        let parent = fx.dir.path().join("pictures");
        let child = parent.join("screenshots");
        let sibling = parent.join("camera_roll");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        let asset = child.join("shot.png");
        std::fs::write(&asset, b"png").unwrap();
        insert_asset(&fx.db, &asset).await;

        let first = add_root(
            &service,
            CreateWatchRootRequest {
                path: child.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(first.outcome, WatchRootCreateOutcome::Added);

        let second = add_root(
            &service,
            CreateWatchRootRequest {
                path: sibling.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(second.outcome, WatchRootCreateOutcome::Added);

        // 先子后父：父根一次性吸收全部子根，已入库素材不受影响
        let upgraded = add_root(
            &service,
            CreateWatchRootRequest {
                path: parent.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(upgraded.outcome, WatchRootCreateOutcome::Replaced);
        assert_eq!(upgraded.replaced_roots.len(), 2);
        let roots = list_roots(&fx.db).await.unwrap();
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].path, upgraded.root.path);
        assert!(upgraded.root.recursive);
        assert_eq!(count(fx.db.pool(), "SELECT COUNT(*) FROM assets").await, 1);

        // 吸收后再加子根：幂等返回已有的父根
        let covered = add_root(
            &service,
            CreateWatchRootRequest {
                path: child.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(covered.outcome, WatchRootCreateOutcome::AlreadyCovered);
        assert_eq!(covered.root.path, upgraded.root.path);
        assert_eq!(list_roots(&fx.db).await.unwrap().len(), 1);

        service.stop().await;
    }

    #[tokio::test]
    async fn add_root_under_existing_parent_is_idempotent() {
        let fx = fixture().await;
        let service = service(&fx);
        let parent = fx.dir.path().join("pictures");
        let child = parent.join("screenshots");
        std::fs::create_dir_all(&child).unwrap();

        let first = add_root(
            &service,
            CreateWatchRootRequest {
                path: parent.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(first.outcome, WatchRootCreateOutcome::Added);

        // 先父后子：与反向顺序收敛到同一个 {parent} 状态
        let second = add_root(
            &service,
            CreateWatchRootRequest {
                path: child.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(second.outcome, WatchRootCreateOutcome::AlreadyCovered);
        assert_eq!(second.root.id, first.root.id);
        let roots = list_roots(&fx.db).await.unwrap();
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].path, first.root.path);

        service.stop().await;
    }

    #[tokio::test]
    async fn remove_root_is_idempotent() {
        let fx = fixture().await;
        let service = service(&fx);
        let watched = fx.dir.path().join("media");
        std::fs::create_dir_all(&watched).unwrap();

        let dto = add_root(
            &service,
            CreateWatchRootRequest {
                path: watched.to_string_lossy().to_string(),
                recursive: Some(true),
            },
        )
        .await
        .unwrap();

        remove_root(&service, &dto.root.id).await.unwrap();
        assert!(list_roots(&fx.db).await.unwrap().is_empty());

        remove_root(&service, &dto.root.id).await.unwrap();
        remove_root(&service, "not-a-real-id").await.unwrap();
        service.stop().await;
    }

    #[tokio::test]
    async fn rename_folder_changes_disk_and_syncs_db_paths() {
        let fx = fixture().await;
        let service = service(&fx);
        let watched = fx.dir.path().join("media");
        std::fs::create_dir_all(&watched).unwrap();
        let file = watched.join("a.png");
        std::fs::write(&file, b"x").unwrap();
        insert_asset(&fx.db, &file).await;

        let dto = add_root(
            &service,
            CreateWatchRootRequest {
                path: watched.to_string_lossy().to_string(),
                recursive: None,
            },
        )
        .await
        .unwrap();

        let renamed = rename_folder(
            &service,
            &dto.root.id,
            RenameWatchFolderRequest {
                new_name: "media-new".to_string(),
                rel: None,
            },
        )
        .await
        .unwrap();
        let expected = fx.dir.path().join("media-new");
        assert_eq!(renamed.path, path_utils::normalize_for_db(&expected));
        assert!(expected.is_dir());
        assert!(!watched.exists());
        assert!(expected.join("a.png").is_file());
        assert_eq!(list_roots(&fx.db).await.unwrap()[0].path, renamed.path);
        let stored: String =
            sqlx::query_scalar("SELECT file_path FROM assets").fetch_one(fx.db.pool()).await.unwrap();
        assert_eq!(stored, path_utils::normalize_for_db(&expected.join("a.png")));

        // 子目录改名：只改磁盘最后一段，并同步该前缀下的素材路径。
        let sub = expected.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        let sub_file = sub.join("b.png");
        std::fs::write(&sub_file, b"y").unwrap();
        insert_asset(&fx.db, &sub_file).await;
        let renamed_sub = rename_folder(
            &service,
            &dto.root.id,
            RenameWatchFolderRequest {
                new_name: "sub2".to_string(),
                rel: Some("sub".to_string()),
            },
        )
        .await
        .unwrap();
        assert_eq!(renamed_sub.name, "sub2");
        assert!(expected.join("sub2").is_dir());
        let stored_sub: String =
            sqlx::query_scalar("SELECT file_path FROM assets WHERE file_name = 'b.png'")
                .fetch_one(fx.db.pool())
                .await
                .unwrap();
        assert_eq!(
            stored_sub,
            path_utils::normalize_for_db(&expected.join("sub2").join("b.png"))
        );

        let invalid = rename_folder(
            &service,
            &dto.root.id,
            RenameWatchFolderRequest {
                new_name: "../escape".to_string(),
                rel: None,
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(invalid, ApiError::InvalidPath(_)));

        service.stop().await;
    }
}
