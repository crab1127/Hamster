//! 物理多库的 HTTP 适配：列出、新建、改名、移除登记、设默认。
//!
//! 注册表在全局库（`{app_dir}/mediaforge.db` 的 `libraries` 表），不随库搬走。
//! **没有「切库」接口**：常驻多库后，换库只是请求里换个 `library_id`（D-092 / D-093）。

use axum::{
    extract::{rejection::JsonRejection, Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    CreateLibraryRequest, CreateLibraryResponse, ExportLibraryRequest, ExportLibraryResponse,
    LibraryDTO, LibraryListResponse, LibraryMetadata, UpdateLibraryRequest, LIBRARIES_PATH,
    LIBRARY_BY_ID_PATH, LIBRARY_DEFAULT_PATH, LIBRARY_EXPORT_PATH, LIBRARY_METADATA_PATH,
};

use crate::{error::ApiError, library, library_export, AppState, LibraryContext};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(LIBRARIES_PATH, get(list_libraries).post(create_library))
        .route(
            LIBRARY_BY_ID_PATH,
            delete(remove_library).patch(update_library),
        )
        .route(LIBRARY_DEFAULT_PATH, post(set_default_library))
        .route(LIBRARY_EXPORT_PATH, post(export_library))
        .route(LIBRARY_METADATA_PATH, get(library_metadata))
}

fn invalid_json(rejection: JsonRejection) -> ApiError {
    tracing::warn!(%rejection, "请求体解析失败");
    ApiError::InvalidRequest(rejection.body_text())
}

fn dto_from_ctx(ctx: &LibraryContext, last_opened: String, is_default: bool) -> LibraryDTO {
    let meta = ctx.meta();
    LibraryDTO {
        id: meta.id.clone(),
        name: meta.name.clone(),
        root: ctx.root().to_string_lossy().to_string(),
        // 注册表还没登记过它（首次启动）时用创建时间兜底，避免列表出现空时间。
        last_opened: if last_opened.is_empty() {
            meta.created_at.clone()
        } else {
            last_opened
        },
        current: is_default,
    }
}

async fn list_libraries(
    State(state): State<AppState>,
) -> Result<Json<LibraryListResponse>, ApiError> {
    let entries = library::list(&state.global).await?;
    let default_id = state
        .registry
        .default_library()
        .await
        .map(|ctx| ctx.id().to_string());

    let mut libraries = entries
        .into_iter()
        .map(|entry| LibraryDTO {
            current: default_id.as_deref() == Some(entry.id.as_str()),
            id: entry.id,
            name: entry.name,
            root: entry.root,
            last_opened: entry.last_opened,
        })
        .collect::<Vec<_>>();

    // 注册表可能还没写入默认库（只读盘、首次启动注册失败）：保底把已打开的库塞进去，
    // 否则界面上会出现「列表里找不到当前库」的自相矛盾。
    for ctx in state.registry.all() {
        if !libraries.iter().any(|item| item.id == ctx.id()) {
            let created_at = ctx.meta().created_at.clone();
            libraries.insert(
                0,
                dto_from_ctx(&ctx, created_at, default_id.as_deref() == Some(ctx.id())),
            );
        }
    }

    Ok(Json(LibraryListResponse {
        libraries,
        current_id: default_id,
    }))
}

/// 新建库：落盘 + 打开 + 登记。建完即可用 `/{id}/api/...` 访问。
async fn create_library(
    State(state): State<AppState>,
    Json(request): Json<CreateLibraryRequest>,
) -> Result<Json<CreateLibraryResponse>, ApiError> {
    let name = request.name.trim();
    if name.is_empty() {
        return Err(ApiError::InvalidRequest("库名不能为空".to_string()));
    }
    if request.root.trim().is_empty() {
        return Err(ApiError::InvalidPath("库目录不能为空".to_string()));
    }

    let root = library::absolute_root(&request.root);
    // 已存在同名目录但里面是别的库：ensure_meta 会读回原库，这时按“打开已有库”处理，
    // 不把它改名——比悄悄覆盖用户数据安全。
    let ctx = state
        .registry
        .open(&root, Some(name))
        .await
        .map_err(|error| ApiError::Internal(error.context("创建库失败")))?;

    let meta = ctx.meta();
    let entry = library::register(&state.global, &meta, &root.to_string_lossy()).await?;

    // 第一个库自动成为默认库：裸 `/api/...`（扩展截图 / 剪藏）必须从一开始就有落点。
    // 只补「还没有默认库」这一种情况，之后由用户在切换器里改。
    if state.registry.default_library_id().await.is_none() {
        if let Err(error) = state.registry.set_default_library(&entry.id).await {
            tracing::warn!(%error, "设置默认库失败，扩展截图 / 剪藏暂时没有落点");
        }
    }
    let default_id = state.registry.default_library_id().await;

    Ok(Json(CreateLibraryResponse {
        library: LibraryDTO {
            id: entry.id.clone(),
            name: entry.name,
            root: entry.root,
            last_opened: entry.last_opened,
            current: default_id.as_deref() == Some(entry.id.as_str()),
        },
    }))
}

/// 改库名。只动展示名：库 id、目录、连接池、数据都不变。
///
/// 两处都要写——库根 `library.json`（库被搬走后仍带名字）与全局注册表（列表读它）。
/// 内存快照由 `ctx.rename` 顺带替换，所以不需要重建 [`LibraryContext`]。
async fn update_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<UpdateLibraryRequest>,
) -> Result<Json<LibraryDTO>, ApiError> {
    let name = request.name.trim();
    if name.is_empty() {
        return Err(ApiError::InvalidRequest("库名不能为空".to_string()));
    }
    if name.chars().count() > 60 {
        return Err(ApiError::InvalidRequest(
            "库名过长（最多 60 字）".to_string(),
        ));
    }

    let ctx = state
        .registry
        .resolve(&id)
        .await
        .map_err(|error| error.into_api_error())?;
    ctx.rename(name)
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("写入库信息失败: {error}")))?;
    library::rename_entry(&state.global, ctx.id(), name).await?;

    let default_id = state.registry.default_library_id().await;
    Ok(Json(dto_from_ctx(
        &ctx,
        String::new(),
        default_id.as_deref() == Some(ctx.id()),
    )))
}

/// 移除登记并关闭连接。**不删磁盘文件**，默认库不能移除。
async fn remove_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<(), ApiError> {
    if state.registry.default_library_id().await.as_deref() == Some(id.as_str())
        || state
            .registry
            .default_library()
            .await
            .map(|ctx| ctx.id().to_string())
            .as_deref()
            == Some(id.as_str())
    {
        return Err(ApiError::InvalidRequest(
            "不能移除默认库，请先把另一个库设为默认".to_string(),
        ));
    }
    library::unregister(&state.global, &id).await?;
    state.registry.close(&id).await;
    Ok(())
}

/// 设为默认库：之后裸 `/api/...`（扩展截图 / 剪藏）都落到它。
async fn set_default_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<LibraryDTO>, ApiError> {
    let ctx = state
        .registry
        .resolve(&id)
        .await
        .map_err(|error| error.into_api_error())?;
    state
        .registry
        .set_default_library(ctx.id())
        .await
        .map_err(ApiError::Internal)?;
    Ok(Json(dto_from_ctx(&ctx, String::new(), true)))
}

/// 备份库 / 导出元数据：把 db 快照与元数据写成文件，`target_dir` 由桌面对话框选出。
async fn export_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<ExportLibraryRequest>, JsonRejection>,
) -> Result<Json<ExportLibraryResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let ctx = state
        .registry
        .resolve(&id)
        .await
        .map_err(|error| error.into_api_error())?;
    let meta = ctx.meta();
    let response = library_export::export(&ctx.db, &ctx.config, &meta, request).await?;
    Ok(Json(response))
}

/// 库元数据清单：备份对话框据此展示「将要备份什么」，也可单独当报告读。
async fn library_metadata(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<LibraryMetadata>, ApiError> {
    let ctx = state
        .registry
        .resolve(&id)
        .await
        .map_err(|error| error.into_api_error())?;
    let meta = ctx.meta();
    Ok(Json(library_export::metadata(&ctx.db, &meta).await?))
}
