//! 可选访问口令（`HDM_AUTH_TOKEN`）。未设置则保持本机默认「无鉴权」。
//!
//! 校验顺序：`Authorization: Bearer` → `X-HDM-Token` → Cookie `hdm_auth`。
//! Cookie 是为了让同源 `EventSource` / `<img>` 也能带上凭证。

use axum::{
    extract::{Request, State},
    http::{header, Method},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use hdm_api_contract::HEALTH_PATH;
use serde::Serialize;

use crate::{error::ApiError, AppState};

pub const AUTH_COOKIE: &str = "hdm_auth";
pub const AUTH_HEADER: &str = "x-hdm-token";
pub const AUTH_STATUS_PATH: &str = "/api/auth/status";

#[derive(Debug, Serialize)]
pub struct AuthStatusResponse {
    /// 服务端是否启用了口令。
    pub required: bool,
    /// 当前请求是否已通过校验（未启用口令时恒为 true）。
    pub authenticated: bool,
}

pub fn router() -> axum::Router<AppState> {
    axum::Router::new().route(AUTH_STATUS_PATH, axum::routing::get(auth_status))
}

async fn auth_status(State(state): State<AppState>, request: Request) -> Json<AuthStatusResponse> {
    let required = state.config.auth_token.is_some();
    let authenticated = !required || token_matches(&state, &request);
    Json(AuthStatusResponse {
        required,
        authenticated,
    })
}

/// 挂在最外层附近：静态资源与健康检查放行，其余 `/api/**` 在启用口令时校验。
pub async fn require_auth(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    if request.method() == Method::OPTIONS {
        return next.run(request).await;
    }

    let path = request.uri().path();
    if !needs_auth(path) {
        return next.run(request).await;
    }

    let Some(expected) = state.config.auth_token.as_deref() else {
        return next.run(request).await;
    };

    if token_matches_expected(expected, &request) {
        return next.run(request).await;
    }

    ApiError::Unauthorized.into_response()
}

fn needs_auth(path: &str) -> bool {
    if path == HEALTH_PATH || path == AUTH_STATUS_PATH {
        return false;
    }
    path == "/api" || path.starts_with("/api/") || path_has_library_api_prefix(path)
}

/// `/{library_id}/api/...` 也要鉴权（rewire 之前就拦）。
fn path_has_library_api_prefix(path: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    let Some((_id, tail)) = rest.split_once('/') else {
        return false;
    };
    tail == "api" || tail.starts_with("api/")
}

fn token_matches(state: &AppState, request: &Request) -> bool {
    match state.config.auth_token.as_deref() {
        Some(expected) => token_matches_expected(expected, request),
        None => true,
    }
}

fn token_matches_expected(expected: &str, request: &Request) -> bool {
    if let Some(header) = request.headers().get(header::AUTHORIZATION) {
        if let Ok(value) = header.to_str() {
            if let Some(token) = value.strip_prefix("Bearer ") {
                if token == expected {
                    return true;
                }
            }
        }
    }
    if let Some(header) = request.headers().get(AUTH_HEADER) {
        if header.as_bytes() == expected.as_bytes() {
            return true;
        }
    }
    if let Some(cookie_header) = request.headers().get(header::COOKIE) {
        if let Ok(cookies) = cookie_header.to_str() {
            for part in cookies.split(';') {
                let part = part.trim();
                if let Some(value) = part.strip_prefix(&format!("{AUTH_COOKIE}=")) {
                    if value == expected {
                        return true;
                    }
                }
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_paths_skip_auth() {
        assert!(!needs_auth("/api/health"));
        assert!(!needs_auth(AUTH_STATUS_PATH));
        assert!(!needs_auth("/"));
        assert!(!needs_auth("/assets/index.js"));
        assert!(!needs_auth("/library"));
    }

    #[test]
    fn api_paths_need_auth() {
        assert!(needs_auth("/api/libraries"));
        assert!(needs_auth("/api/settings"));
        assert!(needs_auth("/lib-a/api/assets"));
    }
}
