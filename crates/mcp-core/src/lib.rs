//! MCP 共用：JSON-RPC 信封 + tools 调度。
//!
//! - 桌面 `hdm-mcp`：stdio transport，backend 打本机 HTTP
//! - `apps/server`：Streamable HTTP `/mcp`，backend 直接走 AppState

mod protocol;
mod tools;

pub use protocol::{JsonRpcError, JsonRpcId, JsonRpcRequest, JsonRpcResponse};
pub use tools::{
    handle_notification, handle_request, tools_schema, ToolBackend, PROTOCOL_VERSION, SERVER_NAME,
};
