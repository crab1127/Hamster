//! 独立部署时托管前端 SPA（编译期嵌入 `web/`，可用 MEDIAFORGE_WEB_DIR 覆盖）。

use std::path::PathBuf;

use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use rust_embed::Embed;

use crate::AppState;

/// `pnpm pack:server` / Docker 构建前会把 `apps/web/dist` 拷进 crate 的 `web/`。
/// 仓库里保留一份占位 `index.html`，保证未先 build 前端时 `cargo check` 仍能通过。
#[derive(Embed)]
#[folder = "web/"]
struct EmbeddedWeb;

/// 去掉开头 `/`，并把目录请求落到 `index.html`（BrowserRouter SPA）。
fn asset_key(path: &str) -> String {
    let trimmed = path.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.ends_with('/') {
        return "index.html".to_string();
    }
    trimmed.to_string()
}

fn content_type_for(path: &str) -> &'static str {
    match PathBuf::from(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn bytes_response(path: &str, bytes: Vec<u8>) -> Response {
    let mut response = Response::new(Body::from(bytes));
    *response.status_mut() = StatusCode::OK;
    if let Ok(value) = HeaderValue::from_str(content_type_for(path)) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    response
}

fn read_disk(root: &std::path::Path, key: &str) -> Option<Vec<u8>> {
    let path = root.join(key);
    // 禁止跳出 web 根（MEDIAFORGE_WEB_DIR 被配成奇怪路径时的兜底）。
    let Ok(canonical_root) = root.canonicalize() else {
        return std::fs::read(&path).ok();
    };
    let Ok(canonical_file) = path.canonicalize() else {
        return None;
    };
    if !canonical_file.starts_with(&canonical_root) {
        return None;
    }
    std::fs::read(canonical_file).ok()
}

fn load_asset(state: &AppState, key: &str) -> Option<(String, Vec<u8>)> {
    if let Some(dir) = state.config.web_dir.as_ref() {
        if let Some(bytes) = read_disk(dir, key) {
            return Some((key.to_string(), bytes));
        }
    }
    EmbeddedWeb::get(key).map(|file| (key.to_string(), file.data.into_owned()))
}

/// API 未命中时的 fallback：静态资源 → `index.html` → 纯文本占位。
pub async fn serve_spa(uri: Uri, State(state): State<AppState>) -> Response {
    let key = asset_key(uri.path());

    // 未匹配的 API 路径不能落进 SPA 首页：否则未知接口会返回 200 + index.html。
    if key == "api" || key.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }

    if let Some((path, bytes)) = load_asset(&state, &key) {
        return bytes_response(&path, bytes);
    }

    // SPA：未知前端路由回 index.html（真实文件 404 仍回页面，由前端路由处理）。
    if !key.contains('.') {
        if let Some((path, bytes)) = load_asset(&state, "index.html") {
            return bytes_response(&path, bytes);
        }
    }

    if key == "index.html" {
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            "hdm-server is running",
        )
            .into_response();
    }

    StatusCode::NOT_FOUND.into_response()
}
