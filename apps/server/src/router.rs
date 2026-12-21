use axum::{
    extract::{OriginalUri, Request, State},
    http::{
        header::{
            self, ACCEPT, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, ETAG, RANGE,
        },
        HeaderName, HeaderValue, Method, Uri,
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use hdm_api_contract::{HealthResponse, HEALTH_PATH};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    trace::TraceLayer,
};

use crate::{
    config::{ConfigError, ServerConfig},
    error::ApiError,
    AppState,
};

/// 所有业务路由都在这里注册，Tauri 端不参与任何业务逻辑。
pub fn build_router(config: &ServerConfig, state: AppState) -> Result<Router, ConfigError> {
    config.validate()?;

    // Range / If-None-Match 是 <video> 播放与 seek 的前提（D-066），
    // 前后端不同源时必须显式放行，否则浏览器会拦在预检。
    let cors = CorsLayer::new()
        .allow_origin(build_allow_origin(config)?)
        .allow_methods([
            Method::GET,
            Method::POST,
            // PUT：导入过滤规则（/api/scan-filter）等整体替换式写接口。
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            CONTENT_TYPE,
            ACCEPT,
            RANGE,
            header::AUTHORIZATION,
            HeaderName::from_static("if-none-match"),
            HeaderName::from_static("if-range"),
            HeaderName::from_static(crate::auth::AUTH_HEADER),
        ])
        .expose_headers([CONTENT_RANGE, ACCEPT_RANGES, CONTENT_LENGTH, ETAG]);

    // 库内路由（素材）。
    //
    // 只注册**一种**形态 `/api/...`：库 id 前缀由外壳中间件在路由匹配之前剥掉（D-096）。
    // 曾经的做法是同一份 router 挂两次（裸挂 + `nest("/{library_id}")`），但 axum 0.8 的
    // `nest` 会把外层路径参数并入内层——内层 `Path<String>` 于是看到 `{library_id, id}`
    // 两个键，反序列化失败被当成编程错误吐 500，所有 by-id 接口全废。
    let library_routes = Router::new().merge(crate::assets::routes::router());

    // 路由与 merge 必须在 with_state 之前完成，否则 Router<AppState> 与 Router<()> 类型不匹配。
    // with_state 只出现一次、放最后，产出可直接交给 axum::serve 的 Router。
    //
    // `/` 与未匹配路径落到嵌入的 SPA（或 MEDIAFORGE_WEB_DIR）；桌面壳仍由 Tauri 托管前端，
    // 独立 `server` 二进制则单文件即可打开完整网页版。
    let app = Router::new()
        .route(HEALTH_PATH, get(health))
        .merge(crate::auth::router())
        // MCP Streamable HTTP：独立部署给远程 Agent（不走库前缀）。
        .merge(crate::mcp::router())
        // 全局路由（库注册表 / 模型 / 工具 / 采集 / 任务中心）：不属于任何库。
        .merge(crate::library_api::router())
        .merge(crate::local_models::router())
        .merge(crate::local_tools::router())
        .merge(crate::assets::collect::router())
        .merge(crate::assets::routes::tasks_router())
        .merge(crate::assets::notifications::router())
        .merge(crate::settings_api::router())
        .merge(library_routes)
        .fallback(crate::web::serve_spa)
        .with_state(state.clone());

    // 外面再套一层，只做「剥前缀 + 认库」。位置很关键：`Router::layer` 是**路由匹配之后**
    // 才执行的，那样改写就晚了（外层 matchit 已经把 `{library_id}` 记进路径参数了）。
    // 换成 `fallback_service` 包住整个 router，中间件才真正跑在所有匹配之前。
    //
    // CorsLayer 必须在 rewire **之外**：认库失败时中间件直接返回，若 CORS 还在内层
    // `app` 上，预检 OPTIONS 会变成无 CORS 头的 404，浏览器只报「CORS / network error」。
    //
    // 鉴权在 CORS 内侧、rewire 外侧：预检放行；业务 API 在改写库前缀前就要校验口令。
    Ok(Router::new()
        .fallback_service(app)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            rewire_library,
        ))
        .layer(middleware::from_fn_with_state(
            state,
            crate::auth::require_auth,
        ))
        .layer(cors)
        // TraceLayer 放最外层：日志里保留带库前缀的原始路径。
        .layer(TraceLayer::new_for_http()))
}

/// 认库 + 把 `/{library_id}/api/...` 改写成 `/api/...`，再交给真正的路由。
///
/// 必须跑在**路由匹配之前**（见 [`build_router`] 的 `fallback_service`），否则改写无效：
/// 匹配阶段已经把 `{library_id}` 记进路径参数，handler 的 `Path<String>` 会看到两个键。
///
/// 没有库前缀的请求（裸 `/api/...`、`/`、健康检查）一律落默认库；
/// 带了库 id 但打不开 → 404 `LIBRARY_NOT_FOUND`，不静默回退（否则「我的素材呢」）。
async fn rewire_library(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Response {
    let original = request.uri().clone();

    let Some((id, rest)) = split_library_prefix(original.path()) else {
        if let Some(ctx) = state.registry.default_library().await {
            request.extensions_mut().insert(ctx);
        }
        return next.run(request).await;
    };

    let ctx = match state.registry.resolve(id).await {
        Ok(ctx) => ctx,
        Err(error) => return error.into_api_error().into_response(),
    };

    // query 必须带过去：`?size=medium`、`?rel=...` 全靠它。
    let target = match original.query() {
        Some(query) => format!("{rest}?{query}"),
        None => rest.to_string(),
    };
    let Ok(uri) = target.parse::<Uri>() else {
        return ApiError::InvalidPath(target).into_response();
    };

    *request.uri_mut() = uri;
    // 原始路径留给日志 / 排查：`TraceLayer` 在最外层，但 handler 看到的已被改写。
    request.extensions_mut().insert(OriginalUri(original));
    request.extensions_mut().insert(ctx);
    next.run(request).await
}

/// 把 `/{library_id}/api/...` 拆成 `(库 id, "/api/...")`；不是库前缀返回 `None`。
///
/// 判定规则：首段不是 `api`、且次段必须是 `api`。`/api/...`（全局路由）与
/// `/lib-a/index` 都不算。
fn split_library_prefix(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix('/')?;
    let (id, tail) = rest.split_at(rest.find('/')?);
    if id.is_empty() || id == "api" {
        return None;
    }
    let second = &tail[1..];
    (second == "api" || second.starts_with("api/")).then_some((id, tail))
}

fn build_allow_origin(config: &ServerConfig) -> Result<AllowOrigin, ConfigError> {
    if config.cors_allow_origins.len() == 1 && config.cors_allow_origins[0] == "*" {
        return Ok(AllowOrigin::any());
    }

    let origins = config
        .cors_allow_origins
        .iter()
        .map(|origin| {
            HeaderValue::from_str(origin)
                .map_err(|_| ConfigError::InvalidCorsOrigin(origin.clone()))
        })
        .collect::<Result<Vec<_>, _>>()?;

    Ok(AllowOrigin::list(origins))
}

/// DB 异常时返回 503 + ErrorResponse；成功时保持 HealthResponse 形状不变。
///
/// 探的是**全局库**：换库不该影响"服务是否活着"。
async fn health(State(state): State<AppState>) -> Result<Json<HealthResponse>, ApiError> {
    if let Err(error) = state.global.ping().await {
        tracing::warn!(%error, "health check: database unavailable");
        return Err(ApiError::DatabaseUnavailable);
    }

    Ok(Json(HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }))
}

#[cfg(test)]
mod tests {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use hdm_api_contract::{
        AssetKind, AssetListResponse, CaptureKind, CreateLibraryResponse, DuplicateListResponse,
        ErrorResponse, ScreenshotCreateResponse, SearchIdsResponse, TagDTO, ASSETS_BATCH_PATH,
        ASSETS_DUPLICATES_PATH, ASSET_BY_ID_PATH, ASSET_SCREENSHOTS_PATH, HEALTH_PATH,
        IMPORT_URL_PATH, LIBRARIES_PATH, SCAN_PATH, SEARCH_IDS_PATH, SEARCH_PATH, TAGS_PATH,
    };
    use tower::ServiceExt;

    use super::*;
    use crate::db::Db;

    async fn test_state() -> (AppState, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let lib_root = dir.path().join("lib");
        let global = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("global connect");
        let models = crate::local_models::open_manager(&dir.path().join("models")).expect("models");
        let config = ServerConfig {
            data_dir: lib_root.clone(),
            db_path: lib_root.join("mediaforge.db"),
            ..ServerConfig::default()
        };
        // 没有「启动库」了：库要显式打开，这里开一个给路由测试用。
        let state = AppState::new(config, global, models);
        let ctx = state
            .registry
            .open(&lib_root, None)
            .await
            .expect("打开测试库");
        // 裸 `/api/...` 落默认库；没有隐式兜底了，测试里显式设上（模拟建库时的自动设默认）。
        state
            .registry
            .set_default_library(ctx.id())
            .await
            .expect("设默认库");
        (state, dir)
    }

    #[tokio::test]
    async fn health_returns_ok_when_db_is_alive() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .uri(HEALTH_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: HealthResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.status, "ok");
    }

    #[tokio::test]
    async fn health_returns_503_when_pool_is_closed() {
        let (state, _dir) = test_state().await;
        let db = state.global.clone();
        let router = build_router(&ServerConfig::default(), state).expect("router");

        db.pool().close().await;

        let response = router
            .oneshot(
                Request::builder()
                    .uri(HEALTH_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.error.code, "DATABASE_UNAVAILABLE");
    }

    #[tokio::test]
    async fn duplicates_returns_empty_page_on_fresh_db() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .uri(ASSETS_DUPLICATES_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: DuplicateListResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(body.groups.is_empty());
        assert_eq!(body.total_groups, 0);
        assert_eq!(body.wasted_bytes, 0);
    }

    #[tokio::test]
    async fn batch_rejects_empty_asset_ids_with_unified_error() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(ASSETS_BATCH_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"action":"delete","asset_ids":[]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.error.code, "INVALID_FILTER");
    }

    #[tokio::test]
    async fn create_tag_returns_201_and_duplicate_conflicts() {
        let (state, _dir) = test_state().await;

        let body = r##"{"name":"  美食 ","color":"#FF5722"}"##;
        let response = build_router(&ServerConfig::default(), state.clone())
            .expect("router")
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TAGS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::CREATED);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let tag: TagDTO = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(tag.name, "美食", "服务端要 trim");
        assert_eq!(tag.color, "#ff5722");

        // 重名 → 409 DUPLICATE_TAG，且走统一错误体。
        let response = build_router(&ServerConfig::default(), state)
            .expect("router")
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TAGS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"name":"美食"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::CONFLICT);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error.error.code, "DUPLICATE_TAG");
    }

    #[tokio::test]
    async fn blank_tag_name_returns_invalid_tag_name() {
        let (state, _dir) = test_state().await;
        let response = build_router(&ServerConfig::default(), state)
            .expect("router")
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TAGS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"name":"   "}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error.error.code, "INVALID_TAG_NAME");
    }

    #[tokio::test]
    async fn search_accepts_empty_body_and_returns_empty_page() {
        let (state, _dir) = test_state().await;

        let response = build_router(&ServerConfig::default(), state)
            .expect("router")
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(SEARCH_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let page: AssetListResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(page.total, 0);
        assert_eq!(page.page, 1);
    }

    #[tokio::test]
    async fn search_ids_accepts_empty_body() {
        let (state, _dir) = test_state().await;
        let response = build_router(&ServerConfig::default(), state)
            .expect("router")
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(SEARCH_IDS_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let ids: SearchIdsResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(ids.total, 0);
        assert!(ids.ids.is_empty());
    }

    #[tokio::test]
    async fn search_ids_rejects_invalid_filter_over_http() {
        let (state, _dir) = test_state().await;
        let response = build_router(&ServerConfig::default(), state)
            .expect("router")
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(SEARCH_IDS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"min_width":100,"max_width":10}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error.error.code, "INVALID_FILTER");
    }

    #[tokio::test]
    async fn patching_or_deleting_missing_asset_is_404() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");
        let uri = ASSET_BY_ID_PATH.replace("{id}", "no-such-asset");

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(&uri)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"usage_status":1}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        let response = router
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(&uri)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn screenshot_upload_over_http_lands_as_file_asset() {
        let dir = tempfile::tempdir().expect("tempdir");
        let lib_root = dir.path().join("lib");
        let global = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("global connect");
        let models = crate::local_models::open_manager(&dir.path().join("models")).expect("models");
        let config = ServerConfig {
            data_dir: lib_root.clone(),
            db_path: lib_root.join("mediaforge.db"),
            ..ServerConfig::default()
        };
        let state = AppState::new(config.clone(), global, models);
        let ctx = state
            .registry
            .open(&lib_root, None)
            .await
            .expect("打开测试库");
        // 截图接口走裸 `/api/...`（扩展不带库 id），必须有默认库。
        state
            .registry
            .set_default_library(ctx.id())
            .await
            .expect("设默认库");
        let router = build_router(&config, state).expect("router");

        // 超过 axum 默认 2MB 的 body：这条就是 DefaultBodyLimit 的回归断言。
        let png = noise_png(1200);
        assert!(png.len() > 2 * 1024 * 1024, "样例图得大于 2MB 才有意义");

        let uri = format!(
            "{ASSET_SCREENSHOTS_PATH}?page_url=https%3A%2F%2Fexample.com%2Fpost%2F1&title=%E4%B8%80%E7%AF%87%E5%A5%BD%E6%96%87%E7%AB%A0&kind=page"
        );
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("content-type", "image/png")
                    .body(Body::from(png))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ScreenshotCreateResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(!body.deduped);
        assert_eq!(body.asset.kind, AssetKind::File);
        assert_eq!(body.asset.capture_kind, Some(CaptureKind::Page));
        assert_eq!(body.asset.file_name, "一篇好文章 - 整页截图.png");
        assert_eq!(
            body.asset.source_url.as_deref(),
            Some("https://example.com/post/1")
        );

        // 列表里也带 capture_kind：卡片角标只靠列表数据，不会为每条再查详情。
        let response = router
            .oneshot(
                Request::builder()
                    .uri("/api/assets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let list: AssetListResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(list.total, 1);
        assert_eq!(list.items[0].capture_kind, Some(CaptureKind::Page));
    }

    /// 随机像素生成的 PNG：噪声压不动，尺寸随边长平方增长。
    fn noise_png(edge: u32) -> Vec<u8> {
        let mut image = image::RgbImage::new(edge, edge);
        let mut seed: u32 = 1;
        for pixel in image.pixels_mut() {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            *pixel = image::Rgb([(seed >> 16) as u8, (seed >> 8) as u8, seed as u8]);
        }
        let mut buffer = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut buffer, image::ImageFormat::Png)
            .expect("编码 PNG");
        buffer.into_inner()
    }

    #[tokio::test]
    async fn import_url_rejects_unsafe_targets_over_http() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        // 内网 / 回环：连请求都不发，直接 400 INVALID_URL（防 SSRF）。
        for url in [
            "http://127.0.0.1/a.jpg",
            "http://10.0.0.1/a.jpg",
            "http://[::1]/a.jpg",
        ] {
            let body = format!(r#"{{"url":"{url}"}}"#);
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(IMPORT_URL_PATH)
                        .header("content-type", "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();

            assert_eq!(response.status(), StatusCode::BAD_REQUEST, "url={url}");
            let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(error.error.code, "INVALID_URL");
        }

        // 非 http(s) 协议同样拦在前面。
        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(IMPORT_URL_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"url":"file:///C:/secret.png"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error.error.code, "INVALID_URL");
    }

    #[tokio::test]
    async fn unknown_route_returns_404() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .uri("/api/nope")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn invalid_thumbnail_size_returns_invalid_filter() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .uri("/api/assets/any-id/thumbnail?size=huge")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        // 提取器拒绝也要走统一错误体，不能返回 axum 的纯文本。
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.error.code, "INVALID_FILTER");
    }

    #[tokio::test]
    async fn malformed_scan_body_returns_invalid_request() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(SCAN_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from("{not json"))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.error.code, "INVALID_REQUEST");
    }

    // ============ 多库路由（迭代 42 / D-093） ============

    #[test]
    fn library_prefix_requires_api_segment() {
        assert_eq!(
            split_library_prefix("/lib-a/api/assets"),
            Some(("lib-a", "/api/assets")),
            "剥掉的前缀必须原样留下后面的路径"
        );
        // 全局路由不能被当成库 id：`/api/...` 一律走默认库。
        assert_eq!(split_library_prefix("/api/assets"), None);
        assert_eq!(split_library_prefix("/api/libraries"), None);
        // 第二段不是 api 就不是库前缀。
        assert_eq!(split_library_prefix("/lib-a/index"), None);
        assert_eq!(split_library_prefix("/"), None);
        // 只有 `/lib-a/api` 也算库前缀（后面没有路由，自然 404）。
        assert_eq!(split_library_prefix("/lib-a/api"), Some(("lib-a", "/api")));
    }

    #[tokio::test]
    async fn prefixed_by_id_routes_only_see_their_own_path_params() {
        // 回归（迭代 45 / D-096）：曾经用 `nest("/{library_id}")` 挂第二份路由，
        // axum 0.8 把外层参数并进内层，`Path<String>` 看到 `{library_id, id}` 两个键，
        // 反序列化失败被当作编程错误 → 所有 by-id 接口 500。裸入口当时是好的，
        // 所以 317 个测试没挡住。
        let (state, _dir) = test_state().await;
        let lib_id = state.registry.all().first().expect("库").id().to_string();
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let id = "01a2b3c4-0000-7000-8000-000000000000";
        for path in [
            format!("/api/assets/{id}"),
            format!("/api/assets/{id}/thumbnail?size=medium"),
            format!("/api/assets/{id}/subtitles/zh"),
            "/api/boards/01a2b3c4-0000-7000-8000-000000000001".to_string(),
            "/api/watch-roots/01a2b3c4-0000-7000-8000-000000000002/subfolders".to_string(),
        ] {
            let uri = format!("/{lib_id}{path}");
            let response = router
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_ne!(
                response.status(),
                StatusCode::INTERNAL_SERVER_ERROR,
                "{uri} 被当成路径参数个数不匹配了"
            );
        }

        // 再确认 handler 真的执行了：素材不存在应走统一错误体 ASSET_NOT_FOUND。
        let uri = format!("/{lib_id}/api/assets/{id}");
        let response = router
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error.error.code, "ASSET_NOT_FOUND");
    }

    #[tokio::test]
    async fn bare_api_falls_back_to_default_library() {
        // 浏览器扩展不带库 id：必须仍能读写（落 app_settings 里的默认库）。
        let (state, _dir) = test_state().await;
        let libs = state.registry.all();
        let lib_id = libs.first().expect("测试已打开一个库").id().to_string();
        // 没有隐式默认库了：显式设一个，模拟「建库时自动成为默认库」之后的状态。
        state
            .registry
            .set_default_library(&lib_id)
            .await
            .expect("设默认库");
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TAGS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"name":"扩展建的标签"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        // 同一个标签在带前缀的入口也能看到：两个入口指向同一个库。
        let uri = format!("/{lib_id}{TAGS_PATH}");
        let response = router
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let tags: Vec<TagDTO> = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(tags.len(), 1);
    }

    #[tokio::test]
    async fn unknown_library_prefix_is_404_with_contract_error() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .oneshot(
                Request::builder()
                    .uri("/no-such-library/api/assets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            error.error.code, "LIBRARY_NOT_FOUND",
            "库 id 无效必须明确报错，不能静默回退到默认库"
        );
    }

    #[tokio::test]
    async fn libraries_are_isolated_by_prefix() {
        let (state, dir) = test_state().await;
        let libs = state.registry.all();
        let lib_id = libs.first().expect("测试已打开一个库").id().to_string();
        let router = build_router(&ServerConfig::default(), state).expect("router");

        // 启动库建一个标签。
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TAGS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"name":"只属于启动库"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        // 新建第二个库（接口会把它打开并登记）。
        let second_root = dir.path().join("lib2");
        let body = serde_json::json!({
            "name": "第二个库",
            "root": second_root.to_string_lossy(),
        })
        .to_string();
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(LIBRARIES_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let created: CreateLibraryResponse = serde_json::from_slice(&bytes).unwrap();
        let second_id = created.library.id;
        assert_ne!(second_id, lib_id);

        // 第二个库看不到启动库的标签。
        let uri = format!("/{second_id}{TAGS_PATH}");
        let response = router
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let tags: Vec<TagDTO> = serde_json::from_slice(&bytes).unwrap();
        assert!(tags.is_empty(), "两个库的标签必须互不可见");

        // 启动库的标签还在。
        let uri = format!("/{lib_id}{TAGS_PATH}");
        let response = router
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let tags: Vec<TagDTO> = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(tags.len(), 1);
    }
}
