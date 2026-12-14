//! 素材域 HTTP 路由。
//!
//! 路径参数使用 axum 0.8 的 `{name}` 语法，全部来自 `hdm_api_contract`。

use std::{convert::Infallible, sync::Arc, time::Duration};

use axum::{
    body::Bytes,
    extract::{
        rejection::{JsonRejection, QueryRejection},
        DefaultBodyLimit, Path, Query, State,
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
use model_runtime::ToolId;
use hdm_api_contract::{
    AssetDTO, AssetListQuery, AssetListResponse, AttachTagsRequest, BatchRequest, BatchResponse,
    CaptureKind, ClipCreateResponse, CreateClipRequest, ExportAssetsRequest, ExportAssetsResponse,
    BoardDTO, BoardDetailDTO, BoardEdgeDTO, BoardNodeDTO,
    CreateBoardEdgeRequest, CreateBoardNodeRequest, CreateBoardRequest, ImportBoardNodesRequest,
    UpdateBoardNodeRequest, UpdateBoardRequest,
    ClearTagAssociationsResponse, CreateLinkRequest, CreateTagRequest,
    CreateTextRequest, CreateVirtualFolderRequest, CreateWatchRootRequest, CreateWebAssetResponse,
    MergeTagsRequest, MergeTagsResponse,
    DuplicateListResponse, FetchSubtitleResponse, ImportUrlRequest,
    ImportUrlResponse, ScanFilterResponse, ScanFilterWarning, ScanRequest, ScanResponse,
    ScanStatusResponse, ScreenshotCreateResponse,
    ScreenshotQuery, SearchIdsResponse,
    SearchRequest, SortField, SortOrder, SubtitleSearchRequest, SubtitleSearchResponse,
    SubtitleSegmentsDTO, SubtitleTrackDTO, TagDTO, ThumbnailSize, TranscribeStartResponse,
    TranscribeStatusDTO, UpdateAssetRequest,
    UpdateScanFilterRequest,
    UpdateTagRequest,
    UpdateVirtualFolderRequest, MoveVirtualFolderRequest, VirtualFolderDTO,
    VirtualFolderMembersRequest, VirtualFolderMembersResponse, VirtualFolderNodeDTO,
    WatchRootDTO, WatchSubfolderDTO,
    ASSETS_BATCH_PATH, ASSETS_DUPLICATES_PATH, ASSETS_EXPORT_PATH, ASSETS_PATH, ASSET_BY_ID_PATH, ASSET_RESTORE_PATH,
    ASSET_CONTENT_PATH, ASSET_SUBTITLES_PATH, ASSET_SUBTITLE_BY_LANG_PATH,
    ASSET_SUBTITLE_FETCH_PATH, ASSET_SUBTITLE_TRANSCRIBE_PATH, ASSET_TAGS_PATH,
    ASSET_LINKS_PATH, ASSET_CLIPS_PATH, ASSET_SCREENSHOTS_PATH, ASSET_TAG_BY_ID_PATH,
    ASSET_TEXTS_PATH, ASSET_THUMBNAIL_PATH,
    EVENTS_PATH, IMPORT_URL_PATH, SCAN_CANCEL_PATH,
    BOARDS_PATH, BOARD_BY_ID_PATH, BOARD_NODES_PATH, BOARD_NODE_PATH, BOARD_NODES_IMPORT_PATH,
    BOARD_EDGES_PATH, BOARD_EDGE_BY_ID_PATH,
    SCAN_PATH, SCAN_STATUS_PATH, SCAN_FILTER_PATH, SEARCH_IDS_PATH, SEARCH_PATH,
    SUBTITLES_SEARCH_PATH, TAGS_MERGE_PATH, TAGS_PATH,
    TAG_ASSOCIATIONS_PATH, TAG_BY_ID_PATH,
    TRASH_EMPTY_PATH, TRASH_ITEM_PATH, TRASH_PATH, VIRTUAL_FOLDERS_PATH,
    VIRTUAL_FOLDERS_TREE_PATH, VIRTUAL_FOLDER_BY_ID_PATH, VIRTUAL_FOLDER_MEMBERS_PATH,
    VIRTUAL_FOLDER_MOVE_PATH, WATCH_ROOTS_PATH, WATCH_ROOT_BY_ID_PATH, WATCH_ROOT_SUBFOLDERS_PATH,
};
use serde::Deserialize;
use tokio_stream::{wrappers::errors::BroadcastStreamRecvError, wrappers::BroadcastStream};

use crate::{
    assets::{
        batch, board,
        db::{self, AssetListParams},
        dto::{load_asset_dtos, Pagination},
        analysis, asr, content, duplicate, export, import, scan_filter, scanner, screenshot, search,
        subtitle, tags, tasks, text_embed, thumbnail, trash, virtual_folder, watcher, web,
    },
    error::ApiError,
    AppState, LibState,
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

/// 任务中心：跨库聚合，挂在全局路由上。
pub fn tasks_router() -> Router<AppState> {
    tasks::router()
}

pub fn router() -> Router<AppState> {
    Router::new()
        // ============ 远程 URL 导入（迭代 20） ============
        .route(IMPORT_URL_PATH, post(import_url))
        // ============ 扫描 ============
        .route(SCAN_PATH, post(start_scan))
        .route(SCAN_STATUS_PATH, get(scan_status))
        .route(SCAN_CANCEL_PATH, post(cancel_scan))
        // ============ 导入过滤规则（迭代 34） ============
        .route(SCAN_FILTER_PATH, get(get_scan_filter).put(put_scan_filter))
        // ============ 素材 ============
        .route(ASSETS_PATH, get(list_assets))
        .route(ASSETS_BATCH_PATH, post(batch_assets))
        .route(ASSETS_EXPORT_PATH, post(export_assets))
        .route(ASSETS_DUPLICATES_PATH, get(list_duplicates))
        .route(
            ASSET_BY_ID_PATH,
            get(asset_detail).patch(update_asset).delete(delete_asset),
        )
        .route(ASSET_RESTORE_PATH, post(restore_asset))
        .route(ASSET_THUMBNAIL_PATH, get(asset_thumbnail))
        .route(ASSET_TAGS_PATH, get(list_asset_tags).post(attach_tags))
        .route(ASSET_TAG_BY_ID_PATH, delete(detach_tag))
        .route(ASSET_CONTENT_PATH, get(content::asset_content))
        // ============ 字幕（迭代 21） ============
        .route(ASSET_SUBTITLES_PATH, get(list_asset_subtitles))
        .route(ASSET_SUBTITLE_FETCH_PATH, post(fetch_asset_subtitles))
        .route(
            ASSET_SUBTITLE_TRANSCRIBE_PATH,
            post(transcribe_asset_subtitles).get(transcribe_status),
        )
        .route(ASSET_SUBTITLE_BY_LANG_PATH, get(get_asset_subtitle))
        .route(SUBTITLES_SEARCH_PATH, post(search_subtitles))
        // ============ 回收站 ============
        .route(TRASH_PATH, get(list_trash))
        .route(TRASH_EMPTY_PATH, post(empty_trash))
        .route(TRASH_ITEM_PATH, delete(purge_trash_item))
        // ============ 标签 ============
        .route(TAGS_PATH, get(list_tags).post(create_tag))
        .route(TAGS_MERGE_PATH, post(merge_tags))
        .route(TAG_BY_ID_PATH, patch(update_tag).delete(delete_tag))
        .route(TAG_ASSOCIATIONS_PATH, delete(clear_tag_associations))
        // ============ 画布（画布为主） ============
        .route(BOARDS_PATH, get(list_boards).post(create_board))
        .route(
            BOARD_BY_ID_PATH,
            get(get_board).patch(update_board).delete(delete_board),
        )
        // 批量导入必须注册在单节点之前：避免 `/nodes/import` 被当成 node_id。
        .route(BOARD_NODES_IMPORT_PATH, post(import_board_nodes))
        .route(BOARD_NODES_PATH, get(get_board_nodes).post(create_board_node))
        .route(
            BOARD_NODE_PATH,
            patch(update_board_node).delete(remove_board_node),
        )
        .route(BOARD_EDGES_PATH, post(create_board_edge))
        .route(BOARD_EDGE_BY_ID_PATH, delete(delete_board_edge))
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
        .route(VIRTUAL_FOLDER_MOVE_PATH, post(move_virtual_folder))
        .route(
            VIRTUAL_FOLDER_MEMBERS_PATH,
            post(add_virtual_folder_members).delete(remove_virtual_folder_members),
        )
        // ============ 网页素材：链接 / 摘录 / 剪藏（迭代 23–24） ============
        .route(ASSET_LINKS_PATH, post(create_link))
        .route(ASSET_TEXTS_PATH, post(create_text))
        .route(ASSET_CLIPS_PATH, post(create_clip))
        // ============ 网页截图（迭代 25） ============
        // 请求体是原始 PNG：axum 默认 2MB 上限会先把整页截图 413 掉，这里单独放宽。
        .route(
            ASSET_SCREENSHOTS_PATH,
            post(create_screenshot).layer(DefaultBodyLimit::max(
                screenshot::MAX_SCREENSHOT_BYTES,
            )),
        )
}

/// `POST /api/import/url`：把远程图片下载并入库（迭代 20 / D-064）。
///
/// 同步完成：图片体积小，客户端需要立刻拿到 `asset_id` 与 `deduped`。
/// 视频 / 音频不走这里，见 `/api/collect/tasks`。
async fn import_url(
    state: LibState,
    payload: Result<Json<ImportUrlRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<ImportUrlResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let response = import::import_url(&state.db, &state.global, &state.library.id, &state.config, request).await?;
    Ok((StatusCode::CREATED, Json(response)))
}

/// `POST /api/assets/scan`：校验路径后立即返回 202，扫描在后台跑。
async fn start_scan(
    state: LibState,
    payload: Result<Json<ScanRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<ScanResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let scan_id = scanner::start_scan(
        &state.scans,
        state.db.clone(),
        state.global.clone(),
        state.library.id.clone(),
        Arc::clone(&state.config),
        state.events.clone(),
        Arc::clone(&state.notifications),
        Arc::clone(&state.scan_filter),
        &request,
    )?;
    Ok((StatusCode::ACCEPTED, Json(ScanResponse { scan_id })))
}

async fn scan_status(
    state: LibState,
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
    state: LibState,
    Path(scan_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.scans.cancel(&scan_id).ok_or(ApiError::ScanNotFound)?;
    Ok(StatusCode::NO_CONTENT)
}

/// 读导入过滤规则。文件不存在时返回空内容 + 预置规则文本。
///
/// 顺带把当前文本的语法错误算出来：设置页重新打开也要能看见「第 N 行有问题」，
/// 而不是只在保存那一刻提示一次。
async fn get_scan_filter(state: LibState) -> Json<ScanFilterResponse> {
    let content = state.scan_filter.read();
    Json(ScanFilterResponse {
        warnings: validate_rules(&content),
        content,
        defaults: scan_filter::default_rules_text(),
    })
}

/// 行级语法校验，转成契约里的 warning 列表。
fn validate_rules(content: &str) -> Vec<ScanFilterWarning> {
    scan_filter::ScanFilter::validate(content)
        .into_iter()
        .map(|error| ScanFilterWarning {
            line: error.line,
            message: error.message,
        })
        .collect()
}

/// 写导入过滤规则。
///
/// 语法错误的**单行会被跳过**，其余规则照常生效，所以这里不因为校验失败而拒绝保存，
/// 只在响应里带回行号让设置页提示（否则用户没法先粘贴再逐行修）。
/// 保存后重启 watcher 让监控侧立刻用上新规则；已入库的素材不受影响。
async fn put_scan_filter(
    state: LibState,
    payload: Result<Json<UpdateScanFilterRequest>, JsonRejection>,
) -> Result<Json<ScanFilterResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let warnings = validate_rules(&request.content);

    state
        .scan_filter
        .write(&request.content)
        .map_err(|error| {
            ApiError::Internal(anyhow::anyhow!(
                "写入导入过滤规则失败 {}: {error}",
                state.scan_filter.path().display()
            ))
        })?;

    if let Err(error) = state.watch.restart().await {
        // 规则已落盘，只是监控侧要等下次重启才生效，不该让保存失败。
        tracing::warn!(error = %format!("{error:#}"), "保存过滤规则后重启监控失败");
    }

    Ok(Json(ScanFilterResponse {
        content: request.content,
        defaults: scan_filter::default_rules_text(),
        warnings,
    }))
}

async fn list_assets(
    state: LibState,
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
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<AssetDTO>, ApiError> {
    let row = db::get_asset(&state.db, &id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;
    let items = load_asset_dtos(&state.db, std::slice::from_ref(&row)).await?;
    let mut asset = items.into_iter().next().ok_or(ApiError::AssetNotFound)?;
    // 正文只在详情里返回：列表一页 50 条各带几万字会把响应撑到几 MB。
    asset.content = web::read_content(&state.db, &id).await?;
    Ok(Json(asset))
}

/// `PATCH /api/assets/{id}`：只改 `usage_status` / `platform_source`，返回更新后的详情。
async fn update_asset(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<UpdateAssetRequest>, JsonRejection>,
) -> Result<Json<AssetDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    // 描述变更要维护文本向量：先记下原始值，request 会被 move 进 db 层。
    let description = request.description.clone();
    db::update_asset(&state.db, &id, request).await?;

    if let Some(raw) = description {
        // 清空要清向量（即使模型已停用，旧行也是脏的）；写入只在启用时入队。
        if raw.trim().is_empty() || state.text.is_enabled() {
            text_embed::sync_after_description_change(&state.db, &state.global, &state.library.id, &id, Some(raw.as_str())).await;
        }
    }

    asset_detail(state, Path(id)).await
}

#[derive(Debug, Deserialize)]
struct DeleteAssetQuery {
    #[serde(default)]
    delete_file: bool,
}

/// `DELETE /api/assets/{id}?delete_file=false`：默认只软删，幂等返回 204。
async fn delete_asset(
    state: LibState,
    Path(id): Path<String>,
    query: Result<Query<DeleteAssetQuery>, QueryRejection>,
) -> Result<StatusCode, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    db::delete_asset(&state.db, &state.global, &state.library.id, &id, query.delete_file).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ============ 字幕（迭代 21 / D-066） ============

async fn list_asset_subtitles(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<Vec<SubtitleTrackDTO>>, ApiError> {
    if db::get_asset(&state.db, &id).await?.is_none() {
        return Err(ApiError::AssetNotFound);
    }
    Ok(Json(subtitle::list_tracks(&state.db, &id).await?))
}

async fn get_asset_subtitle(
    state: LibState,
    Path((id, lang)): Path<(String, String)>,
) -> Result<Json<SubtitleSegmentsDTO>, ApiError> {
    if db::get_asset(&state.db, &id).await?.is_none() {
        return Err(ApiError::AssetNotFound);
    }
    let segments = subtitle::get_segments(&state.db, &id, &lang)
        .await?
        .ok_or(ApiError::SubtitleNotFound)?;
    Ok(Json(segments))
}

/// `POST /api/assets/{id}/subtitles/fetch`：用 `source_url` 回原站补拉字幕。
///
/// 同步完成：只取字幕通常几秒，前端等得起；失败也能立刻告诉用户原因。
async fn fetch_asset_subtitles(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<FetchSubtitleResponse>, ApiError> {
    let asset = db::get_asset(&state.db, &id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;

    let existing = subtitle::list_tracks(&state.db, &id).await?;
    if !existing.is_empty() {
        return Ok(Json(FetchSubtitleResponse {
            status: "exists".to_string(),
            tracks: existing,
        }));
    }

    let Some(url) = asset.source_url.clone() else {
        return Err(ApiError::NoSourceUrl);
    };
    let executable = state.tools.executable(ToolId::YtDlp).ok_or(ApiError::ToolNotReady {
        tool: "yt-dlp".to_string(),
        hint: "去 设置 → 外部工具 点「下载」。".to_string(),
    })?;

    let ffmpeg_dir = state.tools.ffmpeg_dir();
    let subtitles_dir = state.config.subtitles_dir();
    let created = subtitle::fetch_from_source(
        &executable,
        ffmpeg_dir.as_deref(),
        &state.db,
        &state.global,
        &state.library.id,
        &subtitles_dir,
        &id,
        &url,
    )
    .await
    .map_err(|error| ApiError::SubtitleFetchFailed(format!("{error:#}")))?;

    let tracks = subtitle::list_tracks(&state.db, &id).await?;
    Ok(Json(FetchSubtitleResponse {
        status: if created { "created" } else { "none" }.to_string(),
        tracks,
    }))
}

async fn search_subtitles(
    state: LibState,
    payload: Result<Json<SubtitleSearchRequest>, JsonRejection>,
) -> Result<Json<SubtitleSearchResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    if request.query.trim().is_empty() {
        return Err(ApiError::InvalidFilter);
    }
    if !request.semantic {
        return Ok(Json(subtitle::search(&state.db, request).await?));
    }

    // 语义检索：query 用文本模型编码，候选来自 `subtitle_windows`（D-069）。
    if !state.text.is_enabled() {
        return Err(ApiError::ModelNotReady);
    }
    let model_id = state
        .text
        .enabled_model_id()
        .map_err(ApiError::Internal)?
        .ok_or(ApiError::ModelNotReady)?;
    let query = request.query.clone();
    let service = Arc::clone(&state.text);
    let query_vec = tokio::task::spawn_blocking(move || service.encode_query(&query))
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("文本编码 panic: {error}")))?
        .map_err(|_| ApiError::ModelNotReady)?;

    Ok(Json(
        subtitle::search_semantic(&state.db, &request, &model_id, &query_vec).await?,
    ))
}

/// `POST /api/assets/{id}/subtitles/transcribe`：本地 whisper 转写（迭代 22 / D-069）。
///
/// 只入队不等待：转写是分钟级的活，同步请求必然超时。前端轮询 `GET` 同一路径看状态。
async fn transcribe_asset_subtitles(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<TranscribeStartResponse>, ApiError> {
    let asset = db::get_asset(&state.db, &id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;

    // 设置页把「语音转写」关掉后，worker 不会再取这类任务；直接告知，
    // 而不是把任务塞进队列让它永远 pending（前端会一直显示"排队中"）。
    if !state.analysis_limits.job_enabled(analysis::JOB_TRANSCRIBE) {
        return Ok(Json(TranscribeStartResponse {
            status: "disabled".to_string(),
            job_id: None,
            message: Some("「后台分析 → 语音转写」当前已关闭，请先在设置页开启".to_string()),
            tracks: Vec::new(),
        }));
    }

    let kind = thumbnail::media_kind(asset.extension.as_deref());
    if !matches!(
        kind,
        thumbnail::MediaKind::Video | thumbnail::MediaKind::Audio
    ) {
        return Ok(Json(TranscribeStartResponse {
            status: "unsupported".to_string(),
            job_id: None,
            message: Some("只有视频 / 音频可以转写".to_string()),
            tracks: Vec::new(),
        }));
    }

    // 依赖先查：缺什么就明确告诉用户去装什么，而不是入队后失败。
    let models = state.text.models();
    if let Err(missing) = asr::AsrEngine::resolve(&state.tools, models) {
        return Ok(Json(TranscribeStartResponse {
            status: match missing {
                asr::AsrUnavailable::NoTool => "no_tool",
                asr::AsrUnavailable::NoModel => "no_model",
                asr::AsrUnavailable::NoFfmpeg => "no_tool",
            }
            .to_string(),
            job_id: None,
            message: Some(missing.message().to_string()),
            tracks: Vec::new(),
        }));
    }

    let tracks = subtitle::list_tracks(&state.db, &id).await?;
    analysis::enqueue_job(&state.global, &state.library.id, &id, analysis::JOB_TRANSCRIBE, 6).await?;

    Ok(Json(TranscribeStartResponse {
        status: "queued".to_string(),
        job_id: None,
        message: None,
        tracks,
    }))
}

/// `GET /api/assets/{id}/subtitles/transcribe`：最近一次转写任务的状态。
async fn transcribe_status(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<TranscribeStatusDTO>, ApiError> {
    if db::get_asset(&state.db, &id).await?.is_none() {
        return Err(ApiError::AssetNotFound);
    }
    Ok(Json(
        analysis::transcribe_status(&state.global, &state.library.id, &id).await?,
    ))
}

/// `POST /api/assets/{id}/restore`：从回收站还原。
async fn restore_asset(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<AssetDTO>, ApiError> {
    Ok(Json(trash::restore_asset(&state.db, &state.global, &state.library.id, &id).await?))
}

#[derive(Debug, Deserialize)]
struct TrashListQuery {
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn list_trash(
    state: LibState,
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
    state: LibState,
    Path(id): Path<String>,
    query: Result<Query<TrashPurgeQuery>, QueryRejection>,
) -> Result<StatusCode, ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    trash::purge_asset(&state.db, &state.global, &state.library.id, &id, query.delete_file).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
struct EmptyTrashBody {
    #[serde(default)]
    delete_file: bool,
}

/// `POST /api/trash/empty`：清空回收站。空 body 视为不删磁盘文件。
async fn empty_trash(
    state: LibState,
    body: Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    let delete_file = if body.is_empty() {
        false
    } else {
        serde_json::from_slice::<EmptyTrashBody>(&body)
            .map_err(|error| ApiError::InvalidRequest(error.to_string()))?
            .delete_file
    };
    let purged = trash::empty_trash(&state.db, &state.global, &state.library.id, delete_file).await?;
    Ok(Json(serde_json::json!({ "purged": purged })))
}

/// `POST /api/assets/batch`：单事务处理一批素材，返回 `affected` / `skipped`。
async fn batch_assets(
    state: LibState,
    payload: Result<Json<BatchRequest>, JsonRejection>,
) -> Result<Json<BatchResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(batch::execute_batch(&state.db, request).await?))
}

/// `POST /api/assets/export`：把选中素材复制到桌面端选定的目录，按虚拟夹分层。
async fn export_assets(
    state: LibState,
    payload: Result<Json<ExportAssetsRequest>, JsonRejection>,
) -> Result<Json<ExportAssetsResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(export::execute_export(&state.db, request).await?))
}

#[derive(Debug, Deserialize)]
struct DuplicatesQuery {
    page: Option<i64>,
    page_size: Option<i64>,
}

/// `GET /api/assets/duplicates`：按 `full_hash` 分组，只读。
async fn list_duplicates(
    state: LibState,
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
    state: LibState,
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

async fn list_tags(state: LibState) -> Result<Json<Vec<TagDTO>>, ApiError> {
    Ok(Json(tags::list_tags(&state.db).await?))
}

async fn create_tag(
    state: LibState,
    payload: Result<Json<CreateTagRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TagDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let tag = tags::create_tag(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(tag)))
}

async fn update_tag(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<UpdateTagRequest>, JsonRejection>,
) -> Result<Json<TagDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(tags::update_tag(&state.db, &id, request).await?))
}

async fn delete_tag(
    state: LibState,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    tags::delete_tag(&state.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn merge_tags(
    state: LibState,
    payload: Result<Json<MergeTagsRequest>, JsonRejection>,
) -> Result<Json<MergeTagsResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(tags::merge_tags(&state.db, request).await?))
}

async fn clear_tag_associations(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<ClearTagAssociationsResponse>, ApiError> {
    Ok(Json(tags::clear_tag_associations(&state.db, &id).await?))
}

async fn list_asset_tags(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<Vec<TagDTO>>, ApiError> {
    Ok(Json(tags::list_asset_tags(&state.db, &id).await?))
}

async fn attach_tags(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<AttachTagsRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    tags::attach_tags(&state.db, &id, &request.tag_ids).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn detach_tag(
    state: LibState,
    Path((id, tag_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    tags::detach_tag(&state.db, &id, &tag_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ============ 画布（画布为主） ============

async fn list_boards(state: LibState) -> Result<Json<Vec<BoardDTO>>, ApiError> {
    Ok(Json(board::list_boards(&state.db).await?))
}

async fn create_board(
    state: LibState,
    payload: Result<Json<CreateBoardRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<BoardDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let created = board::create_board(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn get_board(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<BoardDetailDTO>, ApiError> {
    Ok(Json(board::get_board_detail(&state.db, &id).await?))
}

async fn update_board(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<UpdateBoardRequest>, JsonRejection>,
) -> Result<Json<BoardDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(board::update_board(&state.db, &id, request).await?))
}

async fn delete_board(
    state: LibState,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    board::delete_board(&state.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_board_nodes(
    state: LibState,
    Path(id): Path<String>,
) -> Result<Json<Vec<BoardNodeDTO>>, ApiError> {
    let detail = board::get_board_detail(&state.db, &id).await?;
    Ok(Json(detail.nodes))
}

async fn create_board_node(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<CreateBoardNodeRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<BoardNodeDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let created = board::create_node(&state.db, &id, request).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn import_board_nodes(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<ImportBoardNodesRequest>, JsonRejection>,
) -> Result<Json<BoardDetailDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(board::import_nodes(&state.db, &id, request).await?))
}

async fn update_board_node(
    state: LibState,
    Path((id, node_id)): Path<(String, String)>,
    payload: Result<Json<UpdateBoardNodeRequest>, JsonRejection>,
) -> Result<Json<BoardNodeDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        board::update_node(&state.db, &id, &node_id, request).await?,
    ))
}

async fn remove_board_node(
    state: LibState,
    Path((id, node_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    board::remove_node(&state.db, &id, &node_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn create_board_edge(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<CreateBoardEdgeRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<BoardEdgeDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let created = board::create_edge(&state.db, &id, request).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn delete_board_edge(
    state: LibState,
    Path((id, edge_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    board::delete_edge(&state.db, &id, &edge_id).await?;
    Ok(StatusCode::NO_CONTENT)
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
    state: LibState,
    body: Bytes,
) -> Result<Json<AssetListResponse>, ApiError> {
    let request = parse_search_request(&body)?;
    Ok(Json(
        search::execute_search_with_engines(
            &state.db,
            request,
            Some(Arc::clone(&state.clip)),
            Some(Arc::clone(&state.text)),
        )
        .await?,
    ))
}

/// `POST /api/search/ids`：只返回当前筛选命中的素材 id，供“按筛选全选”使用。
/// 与 `/api/search` 共用同一套 WHERE 与空 body 兼容写法。
async fn search_asset_ids(
    state: LibState,
    body: Bytes,
) -> Result<Json<SearchIdsResponse>, ApiError> {
    let request = parse_search_request(&body)?;
    Ok(Json(
        search::execute_search_ids_with_engines(
            &state.db,
            request,
            Some(Arc::clone(&state.clip)),
            Some(Arc::clone(&state.text)),
        )
        .await?,
    ))
}

// ============ 监控目录 ============

/// `GET /api/watch-roots`：按创建时间排序，前端直接展示。
async fn list_watch_roots(
    state: LibState,
) -> Result<Json<Vec<WatchRootDTO>>, ApiError> {
    Ok(Json(watcher::list_roots(&state.db).await?))
}

/// `POST /api/watch-roots`：路径校验 → 落库 → 立即挂载，成功返回 201。
async fn create_watch_root(
    state: LibState,
    payload: Result<Json<CreateWatchRootRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<WatchRootDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let dto = watcher::add_root(&state.watch, request).await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

/// `DELETE /api/watch-roots/{id}`：只停监控，不动已入库素材，幂等返回 204。
async fn delete_watch_root(
    state: LibState,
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
    state: LibState,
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
    state: LibState,
) -> Result<Json<Vec<VirtualFolderNodeDTO>>, ApiError> {
    Ok(Json(virtual_folder::list_tree(&state.db).await?))
}

async fn create_virtual_folder(
    state: LibState,
    payload: Result<Json<CreateVirtualFolderRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<VirtualFolderDTO>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let dto = virtual_folder::create_folder(&state.db, request).await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

async fn update_virtual_folder(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<UpdateVirtualFolderRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::update_folder(&state.db, &id, request).await?,
    ))
}

async fn move_virtual_folder(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<MoveVirtualFolderRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderDTO>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::move_folder(&state.db, &id, request).await?,
    ))
}

async fn delete_virtual_folder(
    state: LibState,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    virtual_folder::delete_folder(&state.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn add_virtual_folder_members(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<VirtualFolderMembersRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderMembersResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::add_members(&state.db, &id, request).await?,
    ))
}

async fn remove_virtual_folder_members(
    state: LibState,
    Path(id): Path<String>,
    payload: Result<Json<VirtualFolderMembersRequest>, JsonRejection>,
) -> Result<Json<VirtualFolderMembersResponse>, ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    Ok(Json(
        virtual_folder::remove_members(&state.db, &id, request).await?,
    ))
}

// ============ 网页素材：链接 / 摘录（迭代 23） ============

/// `POST /api/assets/links`：按网址幂等。新建 201，已收藏过返回 200 + `deduped=true`。
async fn create_link(
    state: LibState,
    payload: Result<Json<CreateLinkRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<CreateWebAssetResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let response = web::create_link(&state.db, request).await?;
    let status = if response.deduped {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(response)))
}

/// `POST /api/assets/texts`：存一段选中文字，正文进 `description`。
async fn create_text(
    state: LibState,
    payload: Result<Json<CreateTextRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<CreateWebAssetResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let response = web::create_text(&state.db, request).await?;
    let status = if response.deduped {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(response)))
}

/// `POST /api/assets/clips`：网页剪藏（正文 markdown + 图片落地，迭代 24）。
async fn create_clip(
    state: LibState,
    payload: Result<Json<CreateClipRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<ClipCreateResponse>), ApiError> {
    let Json(request) = payload.map_err(invalid_json)?;
    let response = web::create_clip(
        &state.db,
        &state.global,
        &state.library.id,
        &state.config,
        request,
    )
    .await?;
    let status = if response.deduped {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(response)))
}

/// `POST /api/assets/screenshots`：扩展上传 PNG，存成一条 `file` 素材（迭代 25 / D-076）。
///
/// 请求体是原始 PNG，元信息（页面地址 / 标题 / 整页还是区域）走 query：
/// 不套 JSON + base64 是为了省掉 33% 膨胀，而自定义请求头会多一次 preflight。
async fn create_screenshot(
    state: LibState,
    query: Result<Query<ScreenshotQuery>, QueryRejection>,
    body: Bytes,
) -> Result<(StatusCode, Json<ScreenshotCreateResponse>), ApiError> {
    let Query(query) = query.map_err(invalid_query)?;
    let response = screenshot::create_screenshot(
        &state.db,
        &state.global,
        &state.library.id,
        &state.config,
        query.kind.unwrap_or(CaptureKind::Page),
        query.page_url.as_deref(),
        query.title.as_deref(),
        &body,
    )
    .await?;

    let status = if response.deduped {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(response)))
}

/// SSE：进程级广播（容量 256），不绑某个库。
///
/// 用 [`AppState`] 而不是 [`LibState`]：前端单例连裸 `/api/events`，
/// 零库 / 未设默认库时也能订阅读；分析事件载荷里自带 `library_id`。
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
            TRASH_ITEM_PATH,
            VIRTUAL_FOLDER_BY_ID_PATH,
            VIRTUAL_FOLDER_MEMBERS_PATH,
            MODEL_BY_ID_PATH,
            MODEL_INSTALL_PATH,
            MODEL_CANCEL_PATH,
            MODEL_STATUS_PATH,
            WATCH_ROOT_BY_ID_PATH,
            WATCH_ROOT_SUBFOLDERS_PATH,
            ASSET_LINKS_PATH,
            ASSET_TEXTS_PATH,
            ASSET_CLIPS_PATH,
            ASSET_SCREENSHOTS_PATH,
        ] {
            assert!(!path.contains(':'), "路径不能用 `:param` 语法: {path}");
        }
    }
}
