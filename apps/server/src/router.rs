use axum::{
    extract::State,
    http::{
        header::{ACCEPT, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, ETAG, RANGE},
        HeaderName, HeaderValue, Method,
    },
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
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            CONTENT_TYPE,
            ACCEPT,
            RANGE,
            HeaderName::from_static("if-none-match"),
            HeaderName::from_static("if-range"),
        ])
        .expose_headers([CONTENT_RANGE, ACCEPT_RANGES, CONTENT_LENGTH, ETAG]);

    // 路由与 merge 必须在 with_state 之前完成，否则 Router<AppState> 与 Router<()> 类型不匹配。
    // with_state 只出现一次、放最后，产出可直接交给 axum::serve 的 Router。
    Ok(Router::new()
        .route("/", get(root))
        .route(HEALTH_PATH, get(health))
        .merge(crate::assets::routes::router())
        .merge(crate::local_models::router())
        .merge(crate::local_tools::router())
        .merge(crate::assets::collect::router())
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state))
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

async fn root() -> &'static str {
    "hdm-server is running"
}

/// DB 异常时返回 503 + ErrorResponse；成功时保持 HealthResponse 形状不变。
async fn health(State(state): State<AppState>) -> Result<Json<HealthResponse>, ApiError> {
    if let Err(error) = state.db.ping().await {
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
        AssetKind, AssetListResponse, CaptureKind, CollectionDTO, DuplicateListResponse,
        ErrorResponse, ScreenshotCreateResponse, SearchIdsResponse, TagDTO, ASSETS_BATCH_PATH,
        ASSETS_DUPLICATES_PATH, ASSET_BY_ID_PATH, ASSET_SCREENSHOTS_PATH, COLLECTIONS_PATH,
        COLLECTION_ASSETS_PATH, HEALTH_PATH, IMPORT_URL_PATH, SCAN_PATH, SEARCH_IDS_PATH,
        SEARCH_PATH, TAGS_PATH,
    };
    use tower::ServiceExt;

    use super::*;
    use crate::db::Db;

    async fn test_state() -> (AppState, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Db::connect(&dir.path().join("test.db"))
            .await
            .expect("db connect");
        let models = crate::local_models::open_manager(&dir.path().join("models"))
            .expect("models");
        let state = AppState::new(db, ServerConfig::default(), models);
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
        let db = state.db.clone();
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
    async fn collection_flow_over_http() {
        let (state, _dir) = test_state().await;
        let router = build_router(&ServerConfig::default(), state).expect("router");

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(COLLECTIONS_PATH)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"name":"所有 PNG","filter":{"extensions":["png"]}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let collection: CollectionDTO = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(collection.name, "所有 PNG");

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(COLLECTIONS_PATH)
                    .header("content-type", "application/json")
                    // 类型不对的筛选条件 → 400 INVALID_FILTER，而不是 INVALID_REQUEST。
                    .body(Body::from(
                        r#"{"name":"坏条件","filter":{"min_width":"abc"}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let error: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error.error.code, "INVALID_FILTER");

        // 集合求值走搜索管线，空库 → 0 条。
        let uri = COLLECTION_ASSETS_PATH.replace("{id}", &collection.id);
        let response = router
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let page: AssetListResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(page.total, 0);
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
        let db_path = dir.path().join("shot.db");
        let db = Db::connect(&db_path).await.expect("db connect");
        let models = crate::local_models::open_manager(&dir.path().join("models")).expect("models");
        let config = ServerConfig {
            data_dir: dir.path().to_path_buf(),
            db_path,
            ..ServerConfig::default()
        };
        let state = AppState::new(db, config.clone(), models);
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
        assert_eq!(body.asset.source_url.as_deref(), Some("https://example.com/post/1"));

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
}
