//! 任务中心聚合（迭代 28 / D-084）。
//!
//! 五类后台任务的状态源彼此独立：
//! - 视频下载 → `download_tasks`（`CollectService::list`）
//! - 文件夹扫描 → 内存 `ScanRegistry`（`list_active`）
//! - 素材分析 → `analysis_jobs`（`analysis::list_active_jobs`）
//! - 模型安装 → `ModelManager`
//! - 工具安装 → `ToolManager`
//!
//! 这里只做「读出来 + 归一化 + 分组」，不持有任何状态：页面、侧栏角标、
//! 标题栏指示器都打同一个 `GET /api/tasks`，各自按需轮询。
//!
//! **不返回已完成的任务**：历史留在采集页 / 设置页里看，否则任务页会退化成
//! 日志查看器。`failed` 保留，因为它是「需要人处理」而不是「历史」。

use std::sync::Arc;

use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    Json,
};
use hdm_api_contract::{
    DownloadStateDto, DownloadTaskDTO, ScanState, TaskGroupDTO, TaskItemDTO, TaskSource, TaskState,
    TaskSummaryDTO,
};
use model_runtime::{ModelState, ToolId, ToolState};

use crate::{
    assets::{
        analysis::{self, ActiveJobRow},
        embed::JOB_EMBED,
        text_embed::JOB_EMBED_TEXT,
    },
    error::ApiError,
    AppState,
};

/// 分析任务的明细上限。
///
/// `analysis_jobs` 里 pending 动辄上千条（一次扫描每个素材 3–5 个任务），
/// 全量吐给前端既没必要也会让首屏卡住；计数走 `count_active_jobs` 拿真实值，
/// 明细只给最近的一批，`truncated` 告诉前端「还有更多」。
const ANALYSIS_ITEM_LIMIT: i64 = 200;

// ============ 查询 ============

/// `GET /api/tasks`：顶部汇总 + 非空分组。
pub async fn summary(State(state): State<AppState>) -> Result<Json<TaskSummaryDTO>, ApiError> {
    let mut groups = Vec::new();

    if let Some(group) = download_group(&state).await? {
        groups.push(group);
    }
    if let Some(group) = scan_group(&state) {
        groups.push(group);
    }
    if let Some(group) = analysis_group(&state).await? {
        groups.push(group);
    }
    if let Some(group) = model_group(&state).await? {
        groups.push(group);
    }
    if let Some(group) = tool_group(&state).await {
        groups.push(group);
    }

    let running = groups.iter().map(|group| group.running).sum();
    let waiting = groups.iter().map(|group| group.waiting).sum();
    let failed = groups.iter().map(|group| group.failed).sum();

    // 有失败的排最前（需要人处理），其次按运行中数量降序。
    groups.sort_by(|a, b| {
        (b.failed > 0)
            .cmp(&(a.failed > 0))
            .then(b.running.cmp(&a.running))
    });

    Ok(Json(TaskSummaryDTO {
        running,
        waiting,
        failed,
        groups,
    }))
}

// ============ 各来源 → 分组 ============

async fn download_group(state: &AppState) -> Result<Option<TaskGroupDTO>, ApiError> {
    let tasks = state.collect.list().await?;
    let items: Vec<TaskItemDTO> = tasks
        .into_iter()
        // completed / cancelled 不进任务页，历史在采集页看。
        .filter(|task| {
            !matches!(
                task.state,
                DownloadStateDto::Completed | DownloadStateDto::Cancelled
            )
        })
        .map(download_item)
        .collect();

    let counts = count_items(&items);
    Ok(build_group(
        TaskSource::Download,
        "视频下载",
        items,
        counts,
        false,
    ))
}

fn scan_group(state: &AppState) -> Option<TaskGroupDTO> {
    let items: Vec<TaskItemDTO> = state
        .scans
        .list_active()
        .into_iter()
        .map(|snap| {
            let task_state = match snap.state {
                ScanState::Failed => TaskState::Failed,
                _ => TaskState::Running,
            };
            let progress = if snap.total > 0 {
                Some(snap.scanned as f32 / snap.total as f32)
            } else {
                None
            };
            let detail = if snap.total > 0 {
                Some(format!(
                    "{} / {} 个文件 · 已入库 {}",
                    snap.scanned, snap.total, snap.inserted
                ))
            } else {
                Some(format!("已入库 {} 个", snap.inserted))
            };

            TaskItemDTO {
                id: snap.scan_id,
                library_id: String::new(),
                source: TaskSource::Scan,
                state: task_state,
                title: snap.label,
                subtitle: Some("文件夹扫描".to_string()),
                progress,
                detail,
                error: snap.error,
                cancelable: task_state == TaskState::Running,
                // 多路径在 label 里被折叠成「首个 等 N 个」，没法原样重放；
                // 重试请回「添加文件夹」重新发起。
                retryable: false,
                started_at: Some(snap.started_at),
            }
        })
        .collect();

    let counts = count_items(&items);
    build_group(TaskSource::Scan, "文件夹扫描", items, counts, false)
}

async fn analysis_group(state: &AppState) -> Result<Option<TaskGroupDTO>, ApiError> {
    let rows = analysis::list_active_jobs(&state.global, ANALYSIS_ITEM_LIMIT)
        .await
        .map_err(ApiError::Internal)?;
    let counts_by_state = analysis::count_active_jobs(&state.global)
        .await
        .map_err(ApiError::Internal)?;

    // 计数必须来自 GROUP BY，不能拿被 LIMIT 截过的明细算。
    let mut running = 0u32;
    let mut waiting = 0u32;
    let mut failed = 0u32;
    for (_job_type, state_str, count) in counts_by_state {
        let count = count.max(0) as u32;
        match state_str.as_str() {
            "running" => running += count,
            "pending" => waiting += count,
            "failed" => failed += count,
            _ => {}
        }
    }

    let truncated = (running + waiting + failed) as usize > rows.len();
    let items: Vec<TaskItemDTO> = rows.into_iter().map(analysis_item).collect();

    Ok(build_group(
        TaskSource::Analysis,
        "素材分析",
        items,
        (running, waiting, failed),
        truncated,
    ))
}

async fn model_group(state: &AppState) -> Result<Option<TaskGroupDTO>, ApiError> {
    // 模型列表会摸磁盘；别堵在 tokio worker 上（曾经每次扫几百 MB sha256）。
    let models = Arc::clone(&state.models);
    let models = tokio::task::spawn_blocking(move || models.list())
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("模型列表任务失败: {error}")))?
        .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))?;

    let items: Vec<TaskItemDTO> = models
        .into_iter()
        .filter_map(|model| {
            let task_state = match model.state {
                ModelState::Downloading | ModelState::Verifying => TaskState::Running,
                ModelState::Failed => TaskState::Failed,
                // not_installed / ready / cancelled 不是「正在运行」。
                _ => return None,
            };
            Some(TaskItemDTO {
                id: model.id,
                library_id: String::new(),
                source: TaskSource::Model,
                state: task_state,
                title: model.name,
                subtitle: Some(model.role),
                progress: Some(model.progress),
                detail: Some(human_bytes(model.size_bytes)),
                error: model.error,
                cancelable: task_state == TaskState::Running,
                // 重装要回设置页选下载源（官方 / 国内镜像），任务页不替用户决定。
                retryable: false,
                started_at: None,
            })
        })
        .collect();

    let counts = count_items(&items);
    Ok(build_group(TaskSource::Model, "模型安装", items, counts, false))
}

async fn tool_group(state: &AppState) -> Option<TaskGroupDTO> {
    let tools = state.tools.list().await;

    let items: Vec<TaskItemDTO> = tools
        .into_iter()
        .filter_map(|tool| {
            let task_state = match tool.state {
                ToolState::Downloading | ToolState::Extracting | ToolState::Verifying => {
                    TaskState::Running
                }
                ToolState::Failed => TaskState::Failed,
                _ => return None,
            };
            let detail = if tool.bytes_total > 0 {
                Some(format!(
                    "{} / {}",
                    human_bytes(tool.bytes_downloaded),
                    human_bytes(tool.bytes_total)
                ))
            } else {
                None
            };
            Some(TaskItemDTO {
                id: tool.id,
                library_id: String::new(),
                source: TaskSource::Tool,
                state: task_state,
                title: tool.name,
                subtitle: tool.installed_version,
                progress: Some(tool.progress),
                detail,
                error: tool.error,
                cancelable: task_state == TaskState::Running,
                retryable: false,
                started_at: None,
            })
        })
        .collect();

    let counts = count_items(&items);
    build_group(TaskSource::Tool, "工具安装", items, counts, false)
}

// ============ 明细映射 ============

fn download_item(task: DownloadTaskDTO) -> TaskItemDTO {
    let task_state = match task.state {
        DownloadStateDto::Queued | DownloadStateDto::Paused => TaskState::Waiting,
        DownloadStateDto::Preparing | DownloadStateDto::Downloading => TaskState::Running,
        // completed / cancelled 已在上面过滤，这里只会是 failed。
        _ => TaskState::Failed,
    };

    let mut detail = Vec::new();
    if task.engine == "aria2" {
        detail.push("直链".to_string());
    } else if task.engine == "gallerydl" {
        detail.push("图集".to_string());
    }
    if task.bytes_total > 0 {
        detail.push(format!(
            "{} / {}",
            human_bytes(task.bytes_downloaded),
            human_bytes(task.bytes_total)
        ));
    }
    if let Some(speed) = task.speed_bps {
        detail.push(format!("{}/s", human_bytes(speed)));
    }

    TaskItemDTO {
        id: task.id,
        library_id: task.library_id,
        source: TaskSource::Download,
        state: task_state,
        title: task
            .title
            .or(task.video_id)
            .unwrap_or_else(|| task.url.clone()),
        subtitle: task.uploader,
        progress: Some(task.progress),
        detail: if detail.is_empty() {
            None
        } else {
            Some(detail.join(" · "))
        },
        error: task.error,
        // 已暂停的还能取消；排队中也能取消。
        cancelable: !matches!(task_state, TaskState::Failed),
        retryable: matches!(task_state, TaskState::Waiting | TaskState::Failed),
        started_at: None,
    }
}

fn analysis_item(row: ActiveJobRow) -> TaskItemDTO {
    let task_state = match row.state.as_str() {
        "running" => TaskState::Running,
        "failed" => TaskState::Failed,
        _ => TaskState::Waiting,
    };

    TaskItemDTO {
        title: row.file_name.unwrap_or_else(|| row.asset_id.clone()),
        id: row.id,
        library_id: row.library_id,
        source: TaskSource::Analysis,
        state: task_state,
        subtitle: Some(job_type_label(&row.job_type).to_string()),
        // 单个 job 是离散的，没有连续进度可言。
        progress: None,
        detail: Some(format!(
            "第 {}/{} 次尝试",
            row.attempts + 1,
            row.max_attempts
        )),
        error: row.error_message,
        cancelable: matches!(task_state, TaskState::Running | TaskState::Waiting),
        retryable: task_state == TaskState::Failed,
        started_at: row.started_at,
    }
}

fn job_type_label(job_type: &str) -> &str {
    match job_type {
        analysis::JOB_THUMBNAIL => "缩略图",
        analysis::JOB_COLOR => "主色提取",
        analysis::JOB_HASH_FULL => "完整哈希",
        JOB_EMBED => "图像向量",
        JOB_EMBED_TEXT => "文本向量",
        analysis::JOB_TRANSCRIBE => "语音转写",
        other => other,
    }
}

// ============ 操作 ============

/// `POST /api/tasks/{source}/{id}/cancel`
pub async fn cancel_task(
    State(state): State<AppState>,
    AxumPath((source, id)): AxumPath<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let source = parse_source(&source)?;

    match source {
        TaskSource::Download => state.collect.cancel(&id).await?,
        TaskSource::Scan => {
            state.scans.cancel(&id).ok_or(ApiError::ScanNotFound)?;
        }
        TaskSource::Analysis => {
            if !analysis::cancel_job(&state.global, &id)
                .await
                .map_err(ApiError::Internal)?
            {
                return Err(ApiError::InvalidRequest(
                    "任务已结束或不存在，无需取消".to_string(),
                ));
            }
        }
        TaskSource::Model => state
            .models
            .cancel_install(&id)
            .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))?,
        TaskSource::Tool => {
            let tool = ToolId::parse(&id)
                .ok_or_else(|| ApiError::InvalidRequest(format!("未知工具: {id}")))?;
            state
                .tools
                .cancel_install(tool)
                .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))?;
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/tasks/{source}/{id}/retry`
///
/// 只有下载与分析能在任务页直接重试：扫描失败要重新选路径，模型 / 工具重装
/// 要在设置页选版本与下载源，这两类回对应页面处理，这里明确拒绝而不是假装成功。
pub async fn retry_task(
    State(state): State<AppState>,
    AxumPath((source, id)): AxumPath<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let source = parse_source(&source)?;

    match source {
        TaskSource::Download => state.collect.resume(&id).await?,
        TaskSource::Analysis => {
            if !analysis::retry_job(&state.global, &id)
                .await
                .map_err(ApiError::Internal)?
            {
                return Err(ApiError::InvalidRequest(
                    "已有同类任务在排队，或该任务不处于失败状态".to_string(),
                ));
            }
        }
        TaskSource::Scan | TaskSource::Model | TaskSource::Tool => {
            return Err(ApiError::InvalidRequest(
                "这类任务请回对应页面重试：扫描请重新添加文件夹，模型 / 工具请在设置页重装"
                    .to_string(),
            ))
        }
    }

    Ok(StatusCode::ACCEPTED)
}

fn parse_source(raw: &str) -> Result<TaskSource, ApiError> {
    TaskSource::parse(raw)
        .ok_or_else(|| ApiError::InvalidRequest(format!("未知任务来源: {raw}")))
}

// ============ 工具函数 ============

fn count_items(items: &[TaskItemDTO]) -> (u32, u32, u32) {
    let mut running = 0;
    let mut waiting = 0;
    let mut failed = 0;
    for item in items {
        match item.state {
            TaskState::Running => running += 1,
            TaskState::Waiting => waiting += 1,
            TaskState::Failed => failed += 1,
        }
    }
    (running, waiting, failed)
}

fn build_group(
    source: TaskSource,
    title: &str,
    items: Vec<TaskItemDTO>,
    counts: (u32, u32, u32),
    truncated: bool,
) -> Option<TaskGroupDTO> {
    let (running, waiting, failed) = counts;
    if running == 0 && waiting == 0 && failed == 0 {
        return None;
    }

    let mut parts = Vec::new();
    if running > 0 {
        parts.push(format!("{running} 个进行中"));
    }
    if waiting > 0 {
        parts.push(format!("{waiting} 个排队"));
    }
    if failed > 0 {
        parts.push(format!("{failed} 个失败"));
    }

    Some(TaskGroupDTO {
        source,
        title: title.to_string(),
        summary: parts.join(" · "),
        running,
        waiting,
        failed,
        items,
        truncated,
    })
}

/// 服务端侧的字节格式化：任务页只展示，不需要前端的完整实现。
fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["B", "KB", "MB", "GB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}
