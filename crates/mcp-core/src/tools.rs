//! MCP methods：initialize / tools/list / tools/call。

use async_trait::async_trait;
use serde_json::{json, Value};

use crate::protocol::{JsonRpcError, JsonRpcRequest};

pub const PROTOCOL_VERSION: &str = "2024-11-05";
pub const SERVER_NAME: &str = "hdm-assets";

/// 工具执行后端：stdio 桥打 HTTP，服务端进程内调业务。
#[async_trait]
pub trait ToolBackend: Send + Sync {
    async fn health(&self) -> Result<Value, String>;
    async fn list_libraries(&self) -> Result<Value, String>;
    async fn search_assets(
        &self,
        query: &str,
        library_id: Option<&str>,
        limit: u64,
    ) -> Result<Value, String>;
    async fn get_asset(&self, id: &str, library_id: Option<&str>) -> Result<Value, String>;
}

pub fn handle_notification(request: &JsonRpcRequest) -> Result<(), JsonRpcError> {
    match request.method.as_str() {
        "notifications/initialized" | "initialized" => Ok(()),
        _ => Ok(()),
    }
}

pub async fn handle_request<B: ToolBackend>(
    request: &JsonRpcRequest,
    backend: &B,
    server_version: &str,
) -> Result<Value, JsonRpcError> {
    match request.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {
                "tools": {}
            },
            "serverInfo": {
                "name": SERVER_NAME,
                "version": server_version
            }
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools_schema() })),
        "tools/call" => call_tool(request.params.as_ref(), backend).await,
        other => Err(JsonRpcError::method_not_found(other)),
    }
}

pub fn tools_schema() -> Value {
    json!([
        {
            "name": "health",
            "description": "Check whether the HDM Assets server is healthy.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "list_libraries",
            "description": "List registered media libraries.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "search_assets",
            "description": "Search assets by keyword (FTS). Optional library_id scopes the request.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "q": { "type": "string", "description": "Search query" },
                    "library_id": {
                        "type": "string",
                        "description": "Library id; omit to use the default library"
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Max results / page_size (default 20)",
                        "minimum": 1,
                        "maximum": 100
                    }
                },
                "required": ["q"],
                "additionalProperties": false
            }
        },
        {
            "name": "get_asset",
            "description": "Fetch one asset by id.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "library_id": {
                        "type": "string",
                        "description": "Library id; omit for default library"
                    }
                },
                "required": ["id"],
                "additionalProperties": false
            }
        }
    ])
}

async fn call_tool<B: ToolBackend>(
    params: Option<&Value>,
    backend: &B,
) -> Result<Value, JsonRpcError> {
    let params = params.ok_or_else(|| JsonRpcError::invalid_params("missing params"))?;
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| JsonRpcError::invalid_params("missing tool name"))?;
    let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    let result = match name {
        "health" => backend.health().await,
        "list_libraries" => backend.list_libraries().await,
        "search_assets" => {
            let q = arguments
                .get("q")
                .and_then(|v| v.as_str())
                .ok_or_else(|| JsonRpcError::invalid_params("q is required"))?;
            let limit = arguments
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 100);
            let library_id = arguments
                .get("library_id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            backend.search_assets(q, library_id, limit).await
        }
        "get_asset" => {
            let id = arguments
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| JsonRpcError::invalid_params("id is required"))?;
            let library_id = arguments
                .get("library_id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            backend.get_asset(id, library_id).await
        }
        other => {
            return Err(JsonRpcError::invalid_params(format!(
                "unknown tool: {other}"
            )));
        }
    }
    .map_err(JsonRpcError::internal)?;

    Ok(tool_text_result(result))
}

fn tool_text_result(value: Value) -> Value {
    let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ]
    })
}
