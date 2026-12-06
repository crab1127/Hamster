//! HTTP 适配：把 `model-runtime` 的工具管理接到 `/api/tools*`（迭代 17 / D-060）。

use std::sync::Arc;

use axum::{
    extract::{
        rejection::JsonRejection,
        Path, State,
    },
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    InstallToolRequest, ToolOriginDto, ToolPreferencesDTO, ToolReleaseDTO, ToolStateDto,
    ToolStatusDTO, UpdateToolPreferencesRequest, TOOL_BY_ID_PATH, TOOL_CANCEL_PATH,
    TOOL_INSTALL_PATH, TOOL_LATEST_PATH, TOOL_STATUS_PATH, TOOLS_PATH, TOOLS_PREFERENCES_PATH,
};
use model_runtime::{
    ModelError, ToolId, ToolManager, ToolOrigin, ToolPreferences, ToolRelease, ToolState,
    ToolStatusDto,
};

use crate::{error::ApiError, AppState};

fn invalid_json(rejection: JsonRejection) -> ApiError {
    ApiError::InvalidRequest(rejection.body_text())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(TOOLS_PATH, get(list_tools))
        // 静态段优先于 `{id}`，`preferences` 不会被当成工具 id。
        .route(
            TOOLS_PREFERENCES_PATH,
            get(get_preferences).patch(patch_preferences),
        )
        .route(TOOL_STATUS_PATH, get(tool_status))
        .route(TOOL_LATEST_PATH, get(tool_latest))
        .route(TOOL_INSTALL_PATH, post(install_tool))
        .route(TOOL_CANCEL_PATH, post(cancel_tool))
        .route(TOOL_BY_ID_PATH, delete(uninstall_tool))
}

fn parse_tool(raw: &str) -> Result<ToolId, ApiError> {
    ToolId::parse(raw).ok_or_else(|| ApiError::InvalidRequest(format!("未知工具: {raw}")))
}

fn map_error(error: ModelError) -> ApiError {
    match error {
        ModelError::UnknownTool(id) => ApiError::InvalidRequest(format!("未知工具: {id}")),
        ModelError::UnsupportedTool(id) => {
            ApiError::InvalidRequest(format!("当前平台不支持应用内安装: {id}"))
        }
        ModelError::AlreadyDownloading(id) => {
            ApiError::InvalidRequest(format!("正在下载，请先等待或取消: {id}"))
        }
        ModelError::InvalidPreferences(message) => ApiError::InvalidRequest(message),
        ModelError::ReleaseUnavailable { tool, reason } => {
            ApiError::UpstreamUnavailable(format!("{tool}: {reason}"))
        }
        ModelError::Cancelled => ApiError::InvalidRequest("下载已取消".into()),
        ModelError::NotReady(id) => ApiError::InvalidRequest(format!("尚未就绪: {id}")),
        ModelError::EmptyInput(what) => ApiError::InvalidRequest(format!("文本为空: {what}")),
        ModelError::UnknownModel(id) => ApiError::InvalidRequest(format!("未知模型: {id}")),
        ModelError::ChecksumMismatch { .. }
        | ModelError::Io(_)
        | ModelError::Http(_)
        | ModelError::Json(_) => ApiError::Internal(anyhow::anyhow!(error)),
    }
}

fn map_state(state: ToolState) -> ToolStateDto {
    match state {
        ToolState::NotInstalled => ToolStateDto::NotInstalled,
        ToolState::Downloading => ToolStateDto::Downloading,
        ToolState::Extracting => ToolStateDto::Extracting,
        ToolState::Verifying => ToolStateDto::Verifying,
        ToolState::Ready => ToolStateDto::Ready,
        ToolState::Failed => ToolStateDto::Failed,
        ToolState::Cancelled => ToolStateDto::Cancelled,
    }
}

fn map_origin(origin: ToolOrigin) -> ToolOriginDto {
    match origin {
        ToolOrigin::Managed => ToolOriginDto::Managed,
        ToolOrigin::Sidecar => ToolOriginDto::Sidecar,
        ToolOrigin::Path => ToolOriginDto::Path,
        ToolOrigin::Override => ToolOriginDto::Override,
    }
}

fn map_status(dto: ToolStatusDto) -> ToolStatusDTO {
    ToolStatusDTO {
        id: dto.id,
        name: dto.name,
        description: dto.description,
        license: dto.license,
        homepage: dto.homepage,
        state: map_state(dto.state),
        progress: dto.progress,
        bytes_downloaded: dto.bytes_downloaded,
        bytes_total: dto.bytes_total,
        supported: dto.supported,
        support_note: dto.support_note,
        installed_version: dto.installed_version,
        installed_path: dto.installed_path,
        origin: dto.origin.map(map_origin),
        error: dto.error,
    }
}

fn map_release(release: ToolRelease) -> ToolReleaseDTO {
    ToolReleaseDTO {
        version: release.version,
        size_bytes: release.size_bytes,
        url: release.url,
        sha256: release.sha256,
        published_at: release.published_at,
    }
}

fn map_prefs(prefs: ToolPreferences) -> ToolPreferencesDTO {
    ToolPreferencesDTO {
        github_proxy: prefs.github_proxy,
    }
}

async fn list_tools(State(state): State<AppState>) -> Json<Vec<ToolStatusDTO>> {
    let list = state.tools.list().await;
    Json(list.into_iter().map(map_status).collect())
}

async fn tool_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ToolStatusDTO>, ApiError> {
    let tool = parse_tool(&id)?;
    Ok(Json(map_status(state.tools.status(tool).await)))
}

async fn get_preferences(State(state): State<AppState>) -> Result<Json<ToolPreferencesDTO>, ApiError> {
    let prefs = state.tools.preferences().map_err(map_error)?;
    Ok(Json(map_prefs(prefs)))
}

async fn patch_preferences(
    State(state): State<AppState>,
    payload: Result<Json<UpdateToolPreferencesRequest>, JsonRejection>,
) -> Result<Json<ToolPreferencesDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let prefs = state
        .tools
        .patch_preferences(request.github_proxy.as_deref())
        .map_err(map_error)?;
    Ok(Json(map_prefs(prefs)))
}

/// 「检查更新」：这条会真的联网，所以单独一个端点，列表接口保持纯本地、秒回。
async fn tool_latest(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ToolReleaseDTO>, ApiError> {
    let tool = parse_tool(&id)?;
    let release = state.tools.check_latest(tool).await.map_err(map_error)?;
    Ok(Json(map_release(release)))
}

async fn install_tool(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Option<Json<InstallToolRequest>>,
) -> Result<StatusCode, ApiError> {
    let tool = parse_tool(&id)?;
    let version = payload
        .and_then(|Json(request)| request.version)
        .map(|version| version.trim().to_string())
        .filter(|version| !version.is_empty());
    Arc::clone(&state.tools)
        .start_install(tool, version)
        .map_err(map_error)?;
    Ok(StatusCode::ACCEPTED)
}

async fn cancel_tool(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let tool = parse_tool(&id)?;
    state.tools.cancel_install(tool).map_err(map_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn uninstall_tool(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let tool = parse_tool(&id)?;
    state.tools.uninstall(tool).map_err(map_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// 启动时构造；root 是 `{data_dir}/tools`。
pub fn open_manager(
    root: &std::path::Path,
    ffmpeg_override: Option<std::path::PathBuf>,
) -> Arc<ToolManager> {
    Arc::new(ToolManager::new(root, ffmpeg_override))
}
