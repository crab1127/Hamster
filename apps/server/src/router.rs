use axum::{
    extract::Json,
    http::{header::CONTENT_TYPE, HeaderValue, Method},
    routing::{get, post},
    Router,
};
use hdm_api_contract::{EchoRequest, EchoResponse, HealthResponse, ECHO_PATH, HEALTH_PATH};
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::config::{ConfigError, ServerConfig};

/// 所有业务路由都在这里注册，Tauri 端不参与任何业务逻辑。
pub fn build_router(config: &ServerConfig) -> Result<Router, ConfigError> {
    config.validate()?;

    let cors = CorsLayer::new()
        .allow_origin(build_allow_origin(config)?)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([CONTENT_TYPE]);

    Ok(Router::new()
        .route("/", get(|| async { "hdm-server is running" }))
        .route(HEALTH_PATH, get(health))
        .route(ECHO_PATH, post(echo))
        .layer(cors))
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
