//! HTTP 适配：把 `model-runtime` 接到 `/api/models*`。

use std::sync::Arc;

use axum::{
    extract::{rejection::JsonRejection, Path, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    DownloadSourceDto, ModelPreferencesDTO, ModelStateDto, ModelStatusDTO,
    UpdateModelPreferencesRequest, MODELS_PATH, MODELS_PREFERENCES_PATH, MODEL_BY_ID_PATH,
    MODEL_CANCEL_PATH, MODEL_INSTALL_PATH, MODEL_STATUS_PATH,
};
use model_runtime::{
    DownloadSourceKind, ModelError, ModelManager, ModelPreferences, ModelState, ModelStatusDto,
};

use crate::{error::ApiError, AppState};

fn invalid_json(rejection: JsonRejection) -> ApiError {
    ApiError::InvalidRequest(rejection.body_text())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(MODELS_PATH, get(list_models))
        .route(
            MODELS_PREFERENCES_PATH,
            get(get_preferences).patch(patch_preferences),
        )
        .route(MODEL_STATUS_PATH, get(model_status))
        .route(MODEL_INSTALL_PATH, post(install_model))
        .route(MODEL_CANCEL_PATH, post(cancel_install))
        .route(MODEL_BY_ID_PATH, delete(uninstall_model))
}

fn map_error(error: ModelError) -> ApiError {
    match error {
        ModelError::UnknownModel(id) => ApiError::InvalidRequest(format!("未知模型: {id}")),
        ModelError::AlreadyDownloading(id) => {
            ApiError::InvalidRequest(format!("模型正在下载: {id}"))
        }
        ModelError::NotReady(id) => ApiError::InvalidRequest(format!("模型尚未就绪: {id}")),
        ModelError::Cancelled => ApiError::InvalidRequest("下载已取消".into()),
        ModelError::InvalidPreferences(msg) => ApiError::InvalidRequest(msg),
        ModelError::EmptyInput(what) => ApiError::InvalidRequest(format!("文本为空: {what}")),
        // 工具侧的变体不该出现在模型接口里，出现就是调用方传错了。
        ModelError::UnknownTool(id) => ApiError::InvalidRequest(format!("未知工具: {id}")),
        ModelError::UnsupportedTool(id) => ApiError::InvalidRequest(format!("不支持: {id}")),
        ModelError::ReleaseUnavailable { tool, reason } => {
            ApiError::UpstreamUnavailable(format!("{tool}: {reason}"))
        }
        ModelError::ChecksumMismatch { .. }
        | ModelError::Io(_)
        | ModelError::Http(_)
        | ModelError::Json(_) => ApiError::Internal(anyhow::anyhow!(error)),
    }
}

fn map_state(state: ModelState) -> ModelStateDto {
    match state {
        ModelState::NotInstalled => ModelStateDto::NotInstalled,
        ModelState::Downloading => ModelStateDto::Downloading,
        ModelState::Verifying => ModelStateDto::Verifying,
        ModelState::Ready => ModelStateDto::Ready,
        ModelState::Failed => ModelStateDto::Failed,
        ModelState::Cancelled => ModelStateDto::Cancelled,
    }
}

fn map_status(dto: ModelStatusDto) -> ModelStatusDTO {
    ModelStatusDTO {
        id: dto.id,
        name: dto.name,
        role: dto.role,
        description: dto.description,
        license: dto.license,
        size_bytes: dto.size_bytes,
        state: map_state(dto.state),
        progress: dto.progress,
        enabled: dto.enabled,
        error: dto.error,
    }
}

fn map_source(kind: DownloadSourceKind) -> DownloadSourceDto {
    match kind {
        DownloadSourceKind::Official => DownloadSourceDto::Official,
        DownloadSourceKind::Domestic => DownloadSourceDto::Domestic,
    }
}

fn map_prefs(prefs: ModelPreferences) -> ModelPreferencesDTO {
    ModelPreferencesDTO {
        source: map_source(prefs.source),
        domestic_base: prefs.domestic_base,
        enabled: prefs.enabled,
    }
}

async fn list_models(State(state): State<AppState>) -> Result<Json<Vec<ModelStatusDTO>>, ApiError> {
    // 列表会摸磁盘；放到 blocking 池，避免占满 tokio worker。
    let models = Arc::clone(&state.models);
    let list = tokio::task::spawn_blocking(move || models.list())
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("模型列表任务失败: {error}")))?
        .map_err(map_error)?;
    Ok(Json(list.into_iter().map(map_status).collect()))
}

async fn get_preferences(
    State(state): State<AppState>,
) -> Result<Json<ModelPreferencesDTO>, ApiError> {
    let prefs = state.models.preferences().map_err(map_error)?;
    Ok(Json(map_prefs(prefs)))
}

async fn patch_preferences(
    State(state): State<AppState>,
    payload: Result<Json<UpdateModelPreferencesRequest>, JsonRejection>,
) -> Result<Json<ModelPreferencesDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let source = request.source.map(|s| match s {
        DownloadSourceDto::Official => "official",
        DownloadSourceDto::Domestic => "domestic",
    });
    let prefs = state
        .models
        .patch_preferences(
            source,
            request.domestic_base.as_deref(),
            request.enable_model_id.as_deref(),
            request.disable_role.as_deref(),
        )
        .map_err(map_error)?;

    // 启用/切换模型后丢掉旧会话并补回填（CLIP 走图片向量，文本走向量描述）。
    // 模型是全局的，回填要覆盖所有已打开的库（迭代 42）。
    state.clip.invalidate();
    state.text.invalidate();
    let libraries = state.registry.all();
    if let Some(model_id) = prefs
        .enabled
        .get(model_runtime::ModelRole::EmbeddingClip.as_str())
    {
        for ctx in &libraries {
            if let Err(error) = crate::assets::embed::enqueue_embed_backfill(
                &ctx.db,
                &state.global,
                ctx.id(),
                model_id,
                1000,
            )
            .await
            {
                tracing::warn!(library = %ctx.id(), %error, "启用 CLIP 后 embed 回填失败");
            }
        }
    }

    if let Some(model_id) = prefs
        .enabled
        .get(model_runtime::ModelRole::EmbeddingText.as_str())
    {
        for ctx in &libraries {
            if let Err(error) = crate::assets::text_embed::enqueue_text_backfill(
                &ctx.db,
                &state.global,
                ctx.id(),
                model_id,
                1000,
            )
            .await
            {
                tracing::warn!(library = %ctx.id(), %error, "启用文本模型后 embed_text 回填失败");
            }
        }
    }

    Ok(Json(map_prefs(prefs)))
}

async fn model_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ModelStatusDTO>, ApiError> {
    let status = state.models.status(&id).map_err(map_error)?;
    Ok(Json(map_status(status)))
}

async fn install_model(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.models.start_install(&id).map_err(map_error)?;
    Ok(StatusCode::ACCEPTED)
}

async fn cancel_install(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.models.cancel_install(&id).map_err(map_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn uninstall_model(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.models.uninstall(&id).map_err(map_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// 启动时构造 Manager；失败则启动失败。
pub fn open_manager(models_dir: &std::path::Path) -> Result<Arc<ModelManager>, ApiError> {
    let manager = ModelManager::open(models_dir)
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("初始化模型目录失败: {error}")))?;
    Ok(Arc::new(manager))
}
