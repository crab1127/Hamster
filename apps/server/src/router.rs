use axum::{
    extract::Json,
    http::{header::CONTENT_TYPE, HeaderValue, Method},
    routing::{get, post},
    Router,
};
use hdm_api_contract::{
    EchoRequest, EchoResponse, HealthResponse, ECHO_PATH, HEALTH_PATH,
};
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::config::ServerConfig;

/// 所有业务路由都在这里注册，Tauri 端不参与任何业务逻辑。
pub fn build_router(config: &ServerConfig) -> Router {
    let origin = if config.cors_allow_origin.trim() == "*" {
        AllowOrigin::any()
    } else {
        HeaderValue::from_str(&config.cors_allow_origin)
            .map(AllowOrigin::exact)
            .unwrap_or_else(|_| AllowOrigin::any())
    };
    let cors = CorsLayer::new()
        .allow_origin(origin)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([CONTENT_TYPE]);

    Router::new()
        .route("/", get(|| async { "hdm-server is running" }))
        .route(HEALTH_PATH, get(health))
        .route(ECHO_PATH, post(echo))
        .layer(cors)
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

async fn echo(Json(req): Json<EchoRequest>) -> Json<EchoResponse> {
    Json(EchoResponse {
        message: req.message,
    })
}
