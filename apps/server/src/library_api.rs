//! 物理多库的 HTTP 适配：列出、新建、移除登记、设默认。
//!
//! 注册表在全局库（`{app_dir}/mediaforge.db` 的 `libraries` 表），不随库搬走。
//! **没有「切库」接口**：常驻多库后，换库只是请求里换个 `library_id`（D-092 / D-093）。

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use hdm_api_contract::{
    CreateLibraryRequest, CreateLibraryResponse, LibraryDTO, LibraryListResponse, LIBRARIES_PATH,
    LIBRARY_BY_ID_PATH, LIBRARY_DEFAULT_PATH,
};

use crate::{error::ApiError, library, AppState, LibraryContext};

pub fn router() -> Router<AppState> {
    Router::new()
        .route(LIBRARIES_PATH, get(list_libraries).post(create_library))
        .route(LIBRARY_BY_ID_PATH, delete(remove_library))
        .route(LIBRARY_DEFAULT_PATH, post(set_default_library))
}

fn dto_from_ctx(ctx: &LibraryContext, last_opened: String, is_default: bool) -> LibraryDTO {
    LibraryDTO {
        id: ctx.id().to_string(),
        name: ctx.meta.name.clone(),
        root: ctx.root().to_string_lossy().to_string(),
        // 注册表还没登记过它（首次启动）时用创建时间兜底，避免列表出现空时间。
        last_opened: if last_opened.is_empty() {
            ctx.meta.created_at.clone()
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
    let default_id = state.registry.default_library().await.map(|ctx| ctx.id().to_string());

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
            libraries.insert(
                0,
                dto_from_ctx(&ctx, ctx.meta.created_at.clone(), default_id.as_deref() == Some(ctx.id())),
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

    let entry = library::register(&state.global, ctx.meta.as_ref(), &root.to_string_lossy()).await?;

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

/// 移除登记并关闭连接。**不删磁盘文件**，默认库不能移除。
async fn remove_library(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<(), ApiError> {
    if state.registry.default_library_id().await.as_deref() == Some(id.as_str())
        || state.registry.default_library().await.map(|ctx| ctx.id().to_string()).as_deref()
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
