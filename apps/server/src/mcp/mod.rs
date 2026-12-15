//! MCP Streamable HTTP（`/mcp`）。
//!
//! 独立部署时 Agent 配 `url: http(s)://host:port/mcp`；本机桌面仍用 stdio `hdm-mcp`。
//! 当前实现：POST 回 `application/json`；GET 返回 405（不提供独立 SSE 听流）。

mod backend;
mod http;

pub use http::router;
