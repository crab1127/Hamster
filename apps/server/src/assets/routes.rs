//! 素材域 HTTP 路由。
//!
//! 路径参数使用 axum 0.8 的 `{name}` 语法，全部来自 `hdm_api_contract`。

use std::{convert::Infallible, sync::Arc, time::Duration};

use axum::{
    body::Bytes,
    extract::{
        rejection::{JsonRejection, QueryRejection},
        Path, Query, State,
    },
    http::{header, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{delete, get, patch, post},
    Json, Router,
};
use futures_util::StreamExt;
use hdm_api_contract::{
    AssetDTO, AssetListQuery, AssetListResponse, AttachTagsRequest, BatchRequest, BatchResponse,
    CollectionDTO, CreateCollectionRequest, CreateTagRequest, CreateVirtualFolderRequest,
    CreateWatchRootRequest, DuplicateListResponse, ScanRequest, ScanResponse, ScanStatusResponse,
    SearchIdsResponse, SearchRequest, SortField, SortOrder, TagDTO, ThumbnailSize,
    UpdateAssetRequest, UpdateCollectionRequest, UpdateTagRequest, UpdateVirtualFolderRequest,
    VirtualFolderDTO, VirtualFolderMembersRequest, VirtualFolderMembersResponse,
    VirtualFolderNodeDTO, WatchRootDTO, WatchSubfolderDTO, ASSETS_BATCH_PATH,
    ASSETS_DUPLICATES_PATH, ASSETS_PATH, ASSET_BY_ID_PATH, ASSET_RESTORE_PATH, ASSET_TAGS_PATH,
    ASSET_TAG_BY_ID_PATH, ASSET_THUMBNAIL_PATH, COLLECTIONS_PATH, COLLECTION_ASSETS_PATH,
    COLLECTION_BY_ID_PATH, EVENTS_PATH, SCAN_CANCEL_PATH, SCAN_PATH, SCAN_STATUS_PATH,
    SEARCH_IDS_PATH, SEARCH_PATH, TAGS_PATH, TAG_BY_ID_PATH, TRASH_EMPTY_PATH, TRASH_ITEM_PATH,
    TRASH_PATH, VIRTUAL_FOLDERS_PATH, VIRTUAL_FOLDERS_TREE_PATH, VIRTUAL_FOLDER_BY_ID_PATH,
    VIRTUAL_FOLDER_MEMBERS_PATH, WATCH_ROOTS_PATH, WATCH_ROOT_BY_ID_PATH,
    WATCH_ROOT_SUBFOLDERS_PATH,
};
use serde::Deserialize;
use tokio_stream::{wrappers::errors::BroadcastStreamRecvError, wrappers::BroadcastStream};

use crate::{
    assets::{
        batch, collection,
        db::{self, AssetListParams},
        dto::{load_asset_dtos, Pagination},
        duplicate, scanner, search, tags, trash, virtual_folder, watcher,
    },
    error::ApiError,
    AppState,
};

// 手写 `Result<_, Rejection>` 提取器，把 axum 默认的纯文本 400/422 也收进统一错误体。
fn invalid_query(rejection: QueryRejection) -> ApiError {
    tracing::warn!(%rejection, "查询参数解析失败");
    ApiError::InvalidFilter
}

fn invalid_json(rejection: JsonRejection) -> ApiError {
    tracing::warn!(%rejection, "请求体解析失败");
    ApiError::InvalidRequest(rejection.body_text())
}

/// 集合的请求体解析失败（含 filter 字段类型不对）统一报 `INVALID_FILTER`，
/// 前端只需要处理一种“条件写错了”的错误码。
fn invalid_collection_json(rejection: JsonRejection) -> ApiError {
    tracing::warn!(%rejection, "集合请求体解析失败");
    ApiError::InvalidFilter
}

pub fn router() -> Router<AppState> {
    Router::new()
        // ============ 扫描 ============
        .route(SCAN_PATH, post(start_scan))
        .route(SCAN_STATUS_PATH, get(scan_status))
        .route(SCAN_CANCEL_PATH, post(cancel_scan))
        // ============ 素材 ============
        .route(ASSETS_PATH, get(list_assets))
        .route(ASSETS_BATCH_PATH, post(batch_assets))
        .route(ASSETS_DUPLICATES_PATH, get(list_duplicates))
        .route(
            ASSET_BY_ID_PATH,
            get(asset_detail).patch(update_asset).delete(delete_asset),
        )
        .route(ASSET_RESTORE_PATH, post(restore_asset))
        .route(ASSET_THUMBNAIL_PATH, get(asset_thumbnail))
        .route(ASSET_TAGS_PATH, get(list_asset_tags).post(attach_tags))
        .route(ASSET_TAG_BY_ID_PATH, delete(detach_tag))
        // ============ 回收站 ============
        .route(TRASH_PATH, get(list_trash))
        .route(TRASH_EMPTY_PATH, post(empty_trash))
        .route(TRASH_ITEM_PATH, delete(purge_trash_item))
        // ============ 标签 ============
        .route(TAGS_PATH, get(list_tags).post(create_tag))
        .route(TAG_BY_ID_PATH, patch(update_tag).delete(delete_tag))
        // ============ 智能集合 ============
        .route(
            COLLECTIONS_PATH,
            get(list_collections).post(create_collection),
        )
        .route(
            COLLECTION_BY_ID_PATH,
            patch(update_collection).delete(delete_collection),
        )
        .route(COLLECTION_ASSETS_PATH, get(collection_assets))
        // ============ 搜索 / SSE ============
        .route(SEARCH_PATH, post(search_assets))
        .route(SEARCH_IDS_PATH, post(search_asset_ids))
        .route(EVENTS_PATH, get(events))
        // ============ 监控目录 ============
        .route(
            WATCH_ROOTS_PATH,
            get(list_watch_roots).post(create_watch_root),
        )
        .route(WATCH_ROOT_BY_ID_PATH, delete(delete_watch_root))
        .route(WATCH_ROOT_SUBFOLDERS_PATH, get(list_watch_subfolders))
        // ============ 虚拟文件夹 ============
        .route(VIRTUAL_FOLDERS_TREE_PATH, get(list_virtual_folder_tree))
        .route(
            VIRTUAL_FOLDERS_PATH,
            post(create_virtual_folder),
        )
        .route(
            VIRTUAL_FOLDER_BY_ID_PATH,
            patch(update_virtual_folder).delete(delete_virtual_folder),
        )
        .route(
            VIRTUAL_FOLDER_MEMBERS_PATH,
            post(add_virtual_folder_members).delete(remove_virtual_folder_members),
        )
}

/// `POST /api/assets/scan`：校验路径后立即返回 202，扫描在后台跑。
async fn start_scan(
    State(state): State<AppState>,
    payload: Result<Json<ScanRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<ScanResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let scan_id = scanner::start_scan(
        &state.scans,
        state.db.clone(),
        state.events.clone(),
        &request,
    )?;
    Ok((StatusCode::ACCEPTED, Json(ScanResponse { scan_id })))
}

async fn scan_status(
    State(state): State<AppState>,
    Path(scan_id): Path<String>,
) -> Result<Json<ScanStatusResponse>, ApiError> {
    state
        .scans
        .snapshot(&scan_id)
        .map(Json)
        .ok_or(ApiError::ScanNotFound)
}

/// 取消是幂等的：扫描已经结束也返回 204。
async fn cancel_scan(
    State(state): State<AppState>,
    Path(scan_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.scans.cancel(&scan_id).ok_or(ApiError::ScanNotFound)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_assets(
    State(state): State<AppState>,
    query: Result<Query<AssetListQuery>, QueryRejection>,
) -> Result<Json<AssetListResponse>, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    let pagination = Pagination::new(query.page, query.page_size);
    let sort = query.sort.unwrap_or(SortField::CreatedAt);
    let order = query.order.unwrap_or(SortOrder::Desc);

    let (rows, total) = db::list_assets(
        &state.db,
        AssetListParams {
            page_size: pagination.page_size,
            offset: pagination.offset(),
            sort,
            order,
            project_id: query.project_id.as_deref(),
        },
    )
    .await?;

    Ok(Json(AssetListResponse {
        items: load_asset_dtos(&state.db, &rows).await?,
        total,
        page: pagination.page,
        page_size: pagination.page_size,
    }))
}

async fn asset_detail(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<AssetDTO>, ApiError> {
    let row = db::get_asset(&state.db, &id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;
    let items = load_asset_dtos(&state.db, std::slice::from_ref(&row)).await?;
    items
        .into_iter()
        .next()
        .map(Json)
        .ok_or(ApiError::AssetNotFound)
}

/// `PATCH /api/assets/{id}`：只改 `usage_status` / `platform_source`，返回更新后的详情。
async fn update_asset(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<UpdateAssetRequest>, JsonRejection>,
) -> Result<Json<AssetDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    db::update_asset(&state.db, &id, request).await?;
    asset_detail(State(state), Path(id)).await
}

#[derive(Debug, Deserialize)]
struct DeleteAssetQuery {
    #[serde(default)]
    delete_file: bool,
}

/// `DELETE /api/assets/{id}?delete_file=false`：默认只软删，幂等返回 204。
async fn delete_asset(
    State(state): State<AppState>,
    Path(id): Path<String>,
    query: Result<Query<DeleteAssetQuery>, QueryRejection>,
) -> Result<StatusCode, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    db::delete_asset(&state.db, &id, query.delete_file).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/assets/{id}/restore`：从回收站还原。
async fn restore_asset(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<AssetDTO>, ApiError> {
    Ok(Json(trash::restore_asset(&state.db, &id).await?))
}

#[derive(Debug, Deserialize)]
struct TrashListQuery {
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn list_trash(
    State(state): State<AppState>,
    query: Result<Query<TrashListQuery>, QueryRejection>,
) -> Result<Json<AssetListResponse>, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    Ok(Json(
        trash::list_trash(&state.db, query.page, query.page_size).await?,
    ))
}

#[derive(Debug, Deserialize)]
struct TrashPurgeQuery {
    #[serde(default)]
    delete_file: bool,
}

async fn purge_trash_item(
    State(state): State<AppState>,
    Path(id): Path<String>,
    query: Result<Query<TrashPurgeQuery>, QueryRejection>,
) -> Result<StatusCode, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    trash::purge_asset(&state.db, &id, query.delete_file).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
struct EmptyTrashBody {
    #[serde(default)]
    delete_file: bool,
}

/// `POST /api/trash/empty`：清空回收站。空 body 视为不删磁盘文件。
async fn empty_trash(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    let delete_file = if body.is_empty() {
        false
    } else {
        serde_json::from_slice::<EmptyTrashBody>(&body)
            .map_err(|error| ApiError::InvalidRequest(error.to_string()))?
            .delete_file
    };
    let purged = trash::empty_trash(&state.db, delete_file).await?;
    Ok(Json(serde_json::json!({ "purged": purged })))
}

/// `POST /api/assets/batch`：单事务处理一批素材，返回 `affected` / `skipped`。
async fn batch_assets(
    State(state): State<AppState>,
    payload: Result<Json<BatchRequest>, JsonRejection>,
) -> Result<Json<BatchResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(batch::execute_batch(&state.db, request).await?))
}

#[derive(Debug, Deserialize)]
struct DuplicatesQuery {
    page: Option<i64>,
    page_size: Option<i64>,
}

/// `GET /api/assets/duplicates`：按 `full_hash` 分组，只读。
async fn list_duplicates(
    State(state): State<AppState>,
    query: Result<Query<DuplicatesQuery>, QueryRejection>,
) -> Result<Json<DuplicateListResponse>, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    Ok(Json(
        duplicate::list_duplicates(&state.db, query.page, query.page_size).await?,
    ))
}

#[derive(Debug, Deserialize)]
struct ThumbnailQuery {
    size: Option<ThumbnailSize>,
}

/// 命中返回 WebP 字节流；素材不存在 → 404 ASSET_NOT_FOUND，图没生成 → 404 THUMBNAIL_NOT_READY。
async fn asset_thumbnail(
    State(state): State<AppState>,
    Path(id): Path<String>,
    query: Result<Query<ThumbnailQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    let size = query.size.unwrap_or_default();

    if db::get_asset(&state.db, &id).await?.is_none() {
        return Err(ApiError::AssetNotFound);
    }

    let row = db::thumbnail_row(&state.db, &id, size.as_str())
        .await?
        .ok_or(ApiError::ThumbnailNotReady)?;

    let bytes = match tokio::fs::read(&row.file_path).await {
        Ok(bytes) if !bytes.is_empty() => bytes,
        Ok(_) => return Err(ApiError::ThumbnailNotReady),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(ApiError::ThumbnailNotReady)
        }
        Err(error) => {
            return Err(anyhow::anyhow!("读取缩略图失败 {}: {error}", row.file_path).into())
        }
    };

    Ok((
        [
            (header::CONTENT_TYPE, "image/webp"),
            (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
        ],
        bytes,
    )
        .into_response())
}

// ============ 标签 ============

async fn list_tags(State(state): State<AppState>) -> Result<Json<Vec<TagDTO>>, ApiError> {
    Ok(Json(tags::list_tags(&state.db).await?))
}

async fn create_tag(
    State(state): State<AppState>,
    payload: Result<Json<CreateTagRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TagDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let tag = tags::create_tag(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(tag)))
}

async fn update_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<UpdateTagRequest>, JsonRejection>,
) -> Result<Json<TagDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(tags::update_tag(&state.db, &id, request).await?))
}

async fn delete_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    tags::delete_tag(&state.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_asset_tags(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<TagDTO>>, ApiError> {
    Ok(Json(tags::list_asset_tags(&state.db, &id).await?))
}

async fn attach_tags(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<AttachTagsRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    tags::attach_tags(&state.db, &id, &request.tag_ids).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn detach_tag(
    State(state): State<AppState>,
    Path((id, tag_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    tags::detach_tag(&state.db, &id, &tag_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ============ 智能集合 ============

async fn list_collections(
    State(state): State<AppState>,
) -> Result<Json<Vec<CollectionDTO>>, ApiError> {
    Ok(Json(collection::list_collections(&state.db).await?))
}

async fn create_collection(
    State(state): State<AppState>,
    payload: Result<Json<CreateCollectionRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<CollectionDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_collection_json)?;
    let created = collection::create_collection(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn update_collection(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<UpdateCollectionRequest>, JsonRejection>,
) -> Result<Json<CollectionDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_collection_json)?;
    Ok(Json(
        collection::update_collection(&state.db, &id, request).await?,
    ))
}

async fn delete_collection(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    collection::delete_collection(&state.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct CollectionAssetsQuery {
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<SortField>,
    order: Option<SortOrder>,
}

/// 集合求值：分页/排序由查询参数决定，筛选条件来自集合本身。
async fn collection_assets(
    State(state): State<AppState>,
    Path(id): Path<String>,
    query: Result<Query<CollectionAssetsQuery>, QueryRejection>,
) -> Result<Json<AssetListResponse>, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    Ok(Json(
        collection::evaluate_collection(
            &state.db,
            &id,
            query.page,
            query.page_size,
            query.sort,
            query.order,
        )
        .await?,
    ))
}

// ============ 搜索 ============

/// 搜索类接口共用的请求体解析：空 body 与 `{}` 等价。
///
/// 手动读 `Bytes` 而不是 `Json<SearchRequest>`：后者对空 body 会直接 400，
/// 而契约要求“空 body 也能查”。
fn parse_search_request(body: &Bytes) -> Result<SearchRequest, ApiError> {
    if body.is_empty() {
        Ok(SearchRequest::default())
    } else {
        serde_json::from_slice(body)
            .map_err(|error| ApiError::InvalidRequest(format!("搜索条件解析失败: {error}")))
    }
}

/// `POST /api/search`。空 body 与 `{}` 等价：全部未删除素材。
async fn search_assets(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Json<AssetListResponse>, ApiError> {
    let request = parse_search_request(&body)?;
    Ok(Json(
        search::execute_search_with_clip(&state.db, request, Some(Arc::clone(&state.clip))).await?,
    ))
}

/// `POST /api/search/ids`：只返回当前筛选命中的素材 id，供“按筛选全选”使用。
/// 与 `/api/search` 共用同一套 WHERE 与空 body 兼容写法。
async fn search_asset_ids(
    State(state): State<AppState>,
    body: Bytes,
) -> Result<Json<SearchIdsResponse>, ApiError> {
    let request = parse_search_request(&body)?;
    Ok(Json(
        search::execute_search_ids_with_clip(
            &state.db,
            request,
            Some(Arc::clone(&state.clip)),
        )
        .await?,
    ))
}

// ============ 监控目录 ============

/// `GET /api/watch-roots`：按创建时间排序，前端直接展示。
async fn list_watch_roots(
    State(state): State<AppState>,
) -> Result<Json<Vec<WatchRootDTO>>, ApiError> {
    Ok(Json(watcher::list_roots(&state.db).await?))
}

/// `POST /api/watch-roots`：路径校验 → 落库 → 立即挂载，成功返回 201。
async fn create_watch_root(
    State(state): State<AppState>,
    payload: Result<Json<CreateWatchRootRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<WatchRootDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let dto = watcher::add_root(&state.watch, request).await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

/// `DELETE /api/watch-roots/{id}`：只停监控，不动已入库素材，幂等返回 204。
async fn delete_watch_root(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    watcher::remove_root(&state.watch, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct SubfoldersQuery {
    /// 相对监控根的子路径；缺省列出根下一级。
    rel: Option<String>,
}

/// `GET /api/watch-roots/{id}/subfolders`：按已入库路径聚合下一级子目录。
async fn list_watch_subfolders(
    State(state): State<AppState>,
    Path(id): Path<String>,
    query: Result<Query<SubfoldersQuery>, QueryRejection>,
) -> Result<Json<Vec<WatchSubfolderDTO>>, ApiError> {
    let Query(params) = query.map_err(invalid_query)?;
    Ok(Json(
        watcher::list_subfolders(&state.db, &id, params.rel.as_deref()).await?,
    ))
}

// ============ 虚拟文件夹 ============

async fn list_virtual_folder_tree(
    State(state): State<AppState>,
) -> Result<Json<Vec<VirtualFolderNodeDTO>>, ApiError> {
    Ok(Json(virtual_folder::list_tree(&state.db).await?))
}

async fn create_virtual_folder(
    State(state): State<AppState>,
    payload: Result<Json<CreateVirtualFolderRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<VirtualFolderDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let dto = virtual_folder::create_folder(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

async fn update_virtual_folder(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<UpdateVirtualFolderRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::update_folder(&state.db, &id, request).await?,
    ))
}

async fn delete_virtual_folder(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    virtual_folder::delete_folder(&state.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn add_virtual_folder_members(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<VirtualFolderMembersRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderMembersResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::add_members(&state.db, &id, request).await?,
    ))
}

async fn remove_virtual_folder_members(
    State(state): State<AppState>,
    Path(id): Path<String>,
    payload: Result<Json<VirtualFolderMembersRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderMembersResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::remove_members(&state.db, &id, request).await?,
    ))
}

/// SSE：广播通道容量 256，落后的客户端只记 warn，不断流。
async fn events(
    State(state): State<AppState>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let receiver = state.events.subscribe();
    let stream = BroadcastStream::new(receiver).filter_map(|message| async move {
        match message {
            Ok(event) => Some(Ok(event.into_event())),
            Err(BroadcastStreamRecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "SSE 客户端落后，丢弃部分事件");
                None
            }
        }
    });

    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

#[cfg(test)]
mod tests {
    use hdm_api_contract::*;

    #[test]
    fn route_templates_use_axum_syntax() {
        // axum 0.8 不认 `:id`，误写会在启动时 panic，这里提前拦住。
        for path in [
            SCAN_STATUS_PATH,
            SCAN_CANCEL_PATH,
            ASSET_BY_ID_PATH,
            ASSET_RESTORE_PATH,
            ASSET_THUMBNAIL_PATH,
            ASSET_TAGS_PATH,
            ASSET_TAG_BY_ID_PATH,
            TAG_BY_ID_PATH,
            COLLECTION_BY_ID_PATH,
            COLLECTION_ASSETS_PATH,
            TRASH_ITEM_PATH,
            VIRTUAL_FOLDER_BY_ID_PATH,
            VIRTUAL_FOLDER_MEMBERS_PATH,
            MODEL_BY_ID_PATH,
            MODEL_INSTALL_PATH,
            MODEL_CANCEL_PATH,
            MODEL_STATUS_PATH,
            WATCH_ROOT_BY_ID_PATH,
            WATCH_ROOT_SUBFOLDERS_PATH,
        ] {
            assert!(!path.contains(':'), "路径不能用 `:param` 语法: {path}");
        }
    }
}
