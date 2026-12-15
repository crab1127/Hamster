//! Streamable HTTP：`POST /mcp`（JSON 响应）；未注册 GET → 405。

use axum::{
    extract::State,
    http::{
        header::{ACCEPT, CONTENT_TYPE, ORIGIN},
        HeaderMap, HeaderName, HeaderValue, StatusCode,
    },
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use hdm_api_contract::MCP_PATH;
use hdm_mcp_core::{
    handle_notification, handle_request, JsonRpcError, JsonRpcId, JsonRpcRequest, JsonRpcResponse,
};
use serde_json::Value;
use uuid::Uuid;

use super::backend::AppToolBackend;
use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route(MCP_PATH, post(mcp_post))
}

async fn mcp_post(State(state): State<AppState>, headers: HeaderMap, body: bytes::Bytes) -> Response {
    if let Err(response) = validate_origin(&headers, &state.config.cors_allow_origins) {
        return response;
    }

    let parsed: Result<Value, _> = serde_json::from_slice(&body);
    let Ok(value) = parsed else {
        let response = JsonRpcResponse::error(
            JsonRpcId::Null,
            JsonRpcError::parse_error("invalid JSON body"),
        );
        return (StatusCode::BAD_REQUEST, Json(response)).into_response();
    };

    if value.is_array() {
        return (
            StatusCode::BAD_REQUEST,
            Json(JsonRpcResponse::error(
                JsonRpcId::Null,
                JsonRpcError::invalid_params("JSON-RPC batch is not supported yet"),
            )),
        )
            .into_response();
    }

    let request: JsonRpcRequest = match serde_json::from_value(value) {
        Ok(req) => req,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(JsonRpcResponse::error(
                    JsonRpcId::Null,
                    JsonRpcError::parse_error(error.to_string()),
                )),
            )
                .into_response();
        }
    };

    if request.id.is_none() {
        let _ = handle_notification(&request);
        return StatusCode::ACCEPTED.into_response();
    }

    let id = request.id.clone().unwrap_or(JsonRpcId::Null);
    let backend = AppToolBackend::new(state);
    let version = env!("CARGO_PKG_VERSION");
    let rpc = match handle_request(&request, &backend, version).await {
        Ok(result) => JsonRpcResponse::success(id, result),
        Err(error) => JsonRpcResponse::error(id, error),
    };

    let mut response = Json(rpc).into_response();
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );

    if request.method == "initialize" {
        let session = Uuid::new_v4().to_string();
        if let Ok(value) = HeaderValue::from_str(&session) {
            response
                .headers_mut()
                .insert(HeaderName::from_static("mcp-session-id"), value);
        }
    }

    let _ = headers.get(ACCEPT);
    response
}

/// DNS rebinding 防护：无 Origin（Agent/curl）放行；有 Origin 时须为本机或 CORS 白名单。
fn validate_origin(headers: &HeaderMap, cors_allow: &[String]) -> Result<(), Response> {
    let Some(origin) = headers.get(ORIGIN).and_then(|v| v.to_str().ok()) else {
        return Ok(());
    };
    if origin.eq_ignore_ascii_case("null") {
        return Ok(());
    }
    if cors_allow.len() == 1 && cors_allow[0] == "*" {
        return Ok(());
    }
    if cors_allow.iter().any(|allowed| allowed == origin) {
        return Ok(());
    }
    let Ok(url) = url::Url::parse(origin) else {
        return Err(forbidden_origin());
    };
    match url.host_str() {
        Some("localhost") | Some("127.0.0.1") | Some("::1") => Ok(()),
        _ => Err(forbidden_origin()),
    }
}

fn forbidden_origin() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(JsonRpcResponse::error(
            JsonRpcId::Null,
            JsonRpcError::internal("Origin not allowed for MCP endpoint"),
        )),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use hdm_api_contract::MCP_PATH;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use crate::{config::ServerConfig, db::Db, local_models, router::build_router, AppState};

    async fn test_state() -> (AppState, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let lib_root = dir.path().join("lib");
        let global = Db::connect_global(&dir.path().join("global.db"))
            .await
            .expect("global connect");
        let models = local_models::open_manager(&dir.path().join("models")).expect("models");
        let config = ServerConfig {
            data_dir: lib_root.clone(),
            db_path: lib_root.join("mediaforge.db"),
            ..ServerConfig::default()
        };
        let state = AppState::new(config, global, models);
        let ctx = state
            .registry
            .open(&lib_root, None)
            .await
            .expect("打开测试库");
        state
            .registry
            .set_default_library(ctx.id())
            .await
            .expect("设默认库");
        (state, dir)
    }

    #[tokio::test]
    async fn mcp_initialize_returns_json_and_session_header() {
        let (state, _dir) = test_state().await;
        let config = Arc::clone(&state.config);
        let app = build_router(&config, state).expect("router");

        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(MCP_PATH)
                    .header("content-type", "application/json")
                    .header("accept", "application/json, text/event-stream")
                    .body(Body::from(
                        json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "initialize",
                            "params": {
                                "protocolVersion": "2024-11-05",
                                "capabilities": {},
                                "clientInfo": { "name": "test", "version": "0" }
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().get("mcp-session-id").is_some());
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let value: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["result"]["serverInfo"]["name"], "hdm-assets");
        assert_eq!(value["result"]["protocolVersion"], "2024-11-05");
    }

    #[tokio::test]
    async fn mcp_rejects_foreign_origin() {
        let (state, _dir) = test_state().await;
        let mut config = (*state.config).clone();
        config.cors_allow_origins = vec!["https://app.example.com".into()];
        let state = AppState {
            config: Arc::new(config),
            ..state
        };
        let cfg = Arc::clone(&state.config);
        let app = build_router(&cfg, state).expect("router");

        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(MCP_PATH)
                    .header("content-type", "application/json")
                    .header("origin", "https://evil.example")
                    .body(Body::from(
                        json!({"jsonrpc":"2.0","id":1,"method":"ping"}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
}
