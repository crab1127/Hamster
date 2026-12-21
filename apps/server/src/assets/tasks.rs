//! 任务中心聚合（迭代 28 / D-084，后收窄）。
//!
//! 只聚合三类可操作长任务：
//! - 视频下载 → `download_tasks`
//! - 模型安装 → `ModelManager`
//! - 工具安装 → `ToolManager`
//!
//! 扫描与素材分析静默跑，失败进通知页。下载另附最近完成若干条。

use std::sync::Arc;

use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    DownloadStateDto, DownloadTaskDTO, TaskGroupDTO, TaskItemDTO, TaskSource, TaskState,
    TaskSummaryDTO, TASKS_PATH, TASK_CANCEL_PATH, TASK_PAUSE_PATH, TASK_REMOVE_PATH,
    TASK_RESUME_PATH, TASK_RETRY_PATH,
};
use model_runtime::{ModelState, ToolId, ToolState};

use crate::{assets::analysis, error::ApiError, AppState};

/// 任务中心保留的「最近完成」下载条数上限。
const RECENT_COMPLETED_LIMIT: usize = 20;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(TASKS_PATH, get(summary))
        .route(TASK_CANCEL_PATH, post(cancel_task))
        .route(TASK_RETRY_PATH, post(retry_task))
        .route(TASK_PAUSE_PATH, post(pause_task))
        .route(TASK_RESUME_PATH, post(resume_task))
        .route(TASK_REMOVE_PATH, delete(remove_task))
}

// ============ 查询 ============

/// `GET /api/tasks`：顶部汇总 + 扁平明细。
pub async fn summary(State(state): State<AppState>) -> Result<Json<TaskSummaryDTO>, ApiError> {
    let mut items = Vec::new();

    if let Some(group) = download_group(&state).await? {
        items.extend(group.items);
    }
    if let Some(group) = model_group(&state).await? {
        items.extend(group.items);
    }
    if let Some(group) = tool_group(&state).await {
        items.extend(group.items);
    }

    let running = items
        .iter()
        .filter(|item| item.state == TaskState::Running)
        .count() as u32;
    let waiting = items
        .iter()
        .filter(|item| item.state == TaskState::Waiting)
        .count() as u32;
    let failed = items
        .iter()
        .filter(|item| item.state == TaskState::Failed)
        .count() as u32;
    let completed = items
        .iter()
        .filter(|item| item.state == TaskState::Completed)
        .count() as u32;
    let total_speed_bps = items
        .iter()
        .filter(|item| item.state == TaskState::Running)
        .filter_map(|item| item.speed_bps)
        .sum();

    items.sort_by(|a, b| {
        state_rank(a.state)
            .cmp(&state_rank(b.state))
            .then(source_rank(a.source).cmp(&source_rank(b.source)))
            .then(a.title.cmp(&b.title))
    });

    Ok(Json(TaskSummaryDTO {
        running,
        waiting,
        failed,
        completed,
        total_speed_bps,
        items,
    }))
}

fn state_rank(state: TaskState) -> u8 {
    match state {
        TaskState::Failed => 0,
        TaskState::Running => 1,
        TaskState::Waiting => 2,
        TaskState::Completed => 3,
    }
}

fn source_rank(source: TaskSource) -> u8 {
    match source {
        TaskSource::Download => 0,
        TaskSource::Model => 1,
        TaskSource::Tool => 2,
        _ => 9,
    }
}

// ============ 各来源 → 分组 ============

async fn download_group(state: &AppState) -> Result<Option<TaskGroupDTO>, ApiError> {
    let tasks = state.collect.list().await?;

    let mut active = Vec::new();
    let mut completed = Vec::new();

    for task in tasks {
        match task.state {
            DownloadStateDto::Cancelled => {}
            DownloadStateDto::Completed => completed.push(task),
            _ => active.push(download_item(task)),
        }
    }

    // 最近完成：按 finished_at / updated_at 倒序截断。
    completed.sort_by(|a, b| {
        b.finished_at
            .as_deref()
            .unwrap_or(b.updated_at.as_str())
            .cmp(a.finished_at.as_deref().unwrap_or(a.updated_at.as_str()))
    });
    active.extend(
        completed
            .into_iter()
            .take(RECENT_COMPLETED_LIMIT)
            .map(download_item),
    );

    let counts = count_active(&active);
    Ok(build_group(
        TaskSource::Download,
        "视频下载",
        active,
        counts,
        false,
    ))
}

async fn model_group(state: &AppState) -> Result<Option<TaskGroupDTO>, ApiError> {
    let models = Arc::clone(&state.models);
    let models = tokio::task::spawn_blocking(move || models.list())
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("模型列表任务失败: {error}")))?
        .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))?;

    let items: Vec<TaskItemDTO> = models
        .into_iter()
        .filter_map(|model| {
            let (task_state, phase) = match model.state {
                ModelState::Downloading => (TaskState::Running, "downloading"),
                ModelState::Verifying => (TaskState::Running, "verifying"),
                ModelState::Failed => (TaskState::Failed, "failed"),
                _ => return None,
            };
            Some(TaskItemDTO {
                id: TaskSource::Model.composite_id(&model.id),
                library_id: String::new(),
                source: TaskSource::Model,
                state: task_state,
                phase: Some(phase.to_string()),
                title: model.name,
                subtitle: Some(model.role),
                progress: Some(model.progress),
                detail: Some(human_bytes(model.size_bytes)),
                error: model.error,
                cancelable: task_state == TaskState::Running,
                retryable: false,
                pausable: false,
                removable: false,
                started_at: None,
                finished_at: None,
                bytes_downloaded: None,
                bytes_total: Some(model.size_bytes),
                speed_bps: None,
                eta_seconds: None,
                thumbnail_url: None,
                url: None,
                asset_id: None,
                file_path: None,
                engine: None,
                engine_code: None,
                quality: None,
                duration_ms: None,
            })
        })
        .collect();

    let counts = count_active(&items);
    Ok(build_group(
        TaskSource::Model,
        "模型安装",
        items,
        counts,
        false,
    ))
}

async fn tool_group(state: &AppState) -> Option<TaskGroupDTO> {
    let tools = state.tools.list().await;

    let items: Vec<TaskItemDTO> = tools
        .into_iter()
        .filter_map(|tool| {
            let (task_state, phase) = match tool.state {
                ToolState::Downloading => (TaskState::Running, "downloading"),
                ToolState::Extracting => (TaskState::Running, "extracting"),
                ToolState::Verifying => (TaskState::Running, "verifying"),
                ToolState::Failed => (TaskState::Failed, "failed"),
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
                id: TaskSource::Tool.composite_id(&tool.id),
                library_id: String::new(),
                source: TaskSource::Tool,
                state: task_state,
                phase: Some(phase.to_string()),
                title: tool.name,
                subtitle: tool.installed_version,
                progress: Some(tool.progress),
                detail,
                error: tool.error,
                cancelable: task_state == TaskState::Running,
                retryable: false,
                pausable: false,
                removable: false,
                started_at: None,
                finished_at: None,
                bytes_downloaded: Some(tool.bytes_downloaded),
                bytes_total: Some(tool.bytes_total),
                speed_bps: None,
                eta_seconds: None,
                thumbnail_url: None,
                url: None,
                asset_id: None,
                file_path: None,
                engine: None,
                engine_code: None,
                quality: None,
                duration_ms: None,
            })
        })
        .collect();

    let counts = count_active(&items);
    build_group(TaskSource::Tool, "工具安装", items, counts, false)
}

// ============ 明细映射 ============

fn download_item(task: DownloadTaskDTO) -> TaskItemDTO {
    let (task_state, phase) = match task.state {
        DownloadStateDto::Queued => (TaskState::Waiting, "queued"),
        DownloadStateDto::Paused => (TaskState::Waiting, "paused"),
        DownloadStateDto::Preparing => (TaskState::Running, "preparing"),
        DownloadStateDto::Downloading => (TaskState::Running, "downloading"),
        DownloadStateDto::Failed => (TaskState::Failed, "failed"),
        DownloadStateDto::Completed => (TaskState::Completed, "completed"),
        DownloadStateDto::Cancelled => (TaskState::Failed, "cancelled"),
    };

    let engine_label = match task.engine.as_str() {
        "aria2" => Some("直链"),
        "http" => Some("HTTP"),
        "gallerydl" => Some("图集"),
        "ytdlp" | "" => Some("yt-dlp"),
        "ffmpeg" => Some("直播"),
        other => Some(other),
    };

    let mut detail = Vec::new();
    if let Some(label) = engine_label {
        detail.push(label.to_string());
    }
    if task.engine == "gallerydl" {
        if task.bytes_total > 0 {
            detail.push(format!("{}/{} 个", task.bytes_downloaded, task.bytes_total));
        }
    } else if task.engine == "ffmpeg" {
        if task.bytes_downloaded > 0 {
            detail.push(human_bytes(task.bytes_downloaded));
        }
    } else if task.bytes_total > 0 {
        detail.push(format!(
            "{} / {}",
            human_bytes(task.bytes_downloaded),
            human_bytes(task.bytes_total)
        ));
    }
    if let Some(speed) = task.speed_bps {
        if task.state == DownloadStateDto::Downloading {
            detail.push(format!("{}/s", human_bytes(speed)));
        }
    }
    if let Some(eta) = task.eta_seconds {
        if task.state == DownloadStateDto::Downloading {
            detail.push(format!("剩 {}", human_eta(eta)));
        }
    }

    let pausable = matches!(
        task.state,
        DownloadStateDto::Preparing | DownloadStateDto::Downloading
    );
    let retryable = matches!(
        task.state,
        DownloadStateDto::Paused | DownloadStateDto::Failed
    );
    let cancelable = !matches!(
        task.state,
        DownloadStateDto::Completed | DownloadStateDto::Cancelled | DownloadStateDto::Failed
    );
    let removable = matches!(
        task.state,
        DownloadStateDto::Completed | DownloadStateDto::Failed | DownloadStateDto::Cancelled
    ) || (task.state == DownloadStateDto::Paused
        && (task.engine == "ffmpeg" || task.kind == "live"));

    TaskItemDTO {
        id: TaskSource::Download.composite_id(&task.id),
        library_id: task.library_id,
        source: TaskSource::Download,
        state: task_state,
        phase: Some(phase.to_string()),
        title: task
            .title
            .clone()
            .or(task.video_id.clone())
            .unwrap_or_else(|| task.url.clone()),
        subtitle: task.uploader,
        progress: Some(task.progress),
        detail: if detail.is_empty() {
            None
        } else {
            Some(detail.join(" · "))
        },
        error: task.error,
        cancelable,
        retryable,
        pausable,
        removable,
        started_at: task.started_at,
        finished_at: task.finished_at,
        bytes_downloaded: Some(task.bytes_downloaded),
        bytes_total: Some(task.bytes_total),
        speed_bps: task.speed_bps,
        eta_seconds: task.eta_seconds,
        thumbnail_url: task.thumbnail_url,
        url: Some(task.url),
        asset_id: task.asset_id,
        file_path: task.file_path,
        engine: engine_label.map(str::to_string),
        engine_code: (!task.engine.is_empty()).then(|| task.engine.clone()),
        quality: if task.quality.is_empty() {
            None
        } else {
            Some(task.quality)
        },
        duration_ms: task.duration_ms,
    }
}

// ============ 操作 ============

pub async fn cancel_task(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    let (source, id) = parse_task_id(&task_id)?;

    match source {
        TaskSource::Download => state.collect.cancel(id).await?,
        TaskSource::Scan => {
            state.scans.cancel(id).ok_or(ApiError::ScanNotFound)?;
        }
        TaskSource::Analysis => {
            if !analysis::cancel_job(&state.global, id)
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
            .cancel_install(id)
            .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))?,
        TaskSource::Tool => {
            let tool = ToolId::parse(id)
                .ok_or_else(|| ApiError::InvalidRequest(format!("未知工具: {id}")))?;
            state
                .tools
                .cancel_install(tool)
                .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))?;
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

pub async fn retry_task(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    let (source, id) = parse_task_id(&task_id)?;

    match source {
        TaskSource::Download => {
            state.collect.resume(id).await?;
            state.collect.pump();
        }
        TaskSource::Analysis => {
            if !analysis::retry_job(&state.global, id)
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

/// `POST /api/tasks/{id}/pause` —— 目前仅下载支持。
pub async fn pause_task(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    let (source, id) = parse_task_id(&task_id)?;
    match source {
        TaskSource::Download => state.collect.pause(id).await?,
        _ => return Err(ApiError::InvalidRequest("只有下载任务支持暂停".to_string())),
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/tasks/{id}/resume` —— 下载的暂停/失败继续。
pub async fn resume_task(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    let (source, id) = parse_task_id(&task_id)?;
    match source {
        TaskSource::Download => {
            state.collect.resume(id).await?;
            state.collect.pump();
        }
        _ => return Err(ApiError::InvalidRequest("只有下载任务支持继续".to_string())),
    }
    Ok(StatusCode::ACCEPTED)
}

/// `DELETE /api/tasks/{id}` —— 删除下载任务记录。
pub async fn remove_task(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> Result<StatusCode, ApiError> {
    let (source, id) = parse_task_id(&task_id)?;
    match source {
        TaskSource::Download => {
            state.collect.remove(id).await?;
            state.collect.pump();
        }
        _ => {
            return Err(ApiError::InvalidRequest(
                "只有下载任务支持删除记录".to_string(),
            ))
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

fn parse_task_id(raw: &str) -> Result<(TaskSource, &str), ApiError> {
    TaskSource::split_composite(raw)
        .ok_or_else(|| ApiError::InvalidRequest(format!("非法任务 id: {raw}")))
}

// ============ 工具函数 ============

fn count_active(items: &[TaskItemDTO]) -> (u32, u32, u32) {
    let mut running = 0;
    let mut waiting = 0;
    let mut failed = 0;
    for item in items {
        match item.state {
            TaskState::Running => running += 1,
            TaskState::Waiting => waiting += 1,
            TaskState::Failed => failed += 1,
            TaskState::Completed => {}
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
    if items.is_empty() {
        return None;
    }
    let (running, waiting, failed) = counts;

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

fn human_eta(seconds: u64) -> String {
    if seconds >= 3600 {
        format!("{} 时 {} 分", seconds / 3600, (seconds % 3600) / 60)
    } else if seconds >= 60 {
        format!("{} 分 {} 秒", seconds / 60, seconds % 60)
    } else {
        format!("{seconds} 秒")
    }
}
