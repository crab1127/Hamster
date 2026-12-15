//! stdio MCP：Agent 起本进程，本进程探活/拉起桌面宿主后，用本机 HTTP 调业务 API。
//!
//! 远程独立部署请改用服务端 Streamable HTTP：`POST {base}/mcp`（见 apps/server/src/mcp）。
//! stdout 只允许 MCP JSON-RPC 行；日志一律 stderr。

mod host;

use std::io::{self, BufRead, Write};

use hdm_mcp_core::{
    handle_notification, handle_request, JsonRpcError, JsonRpcId, JsonRpcRequest, JsonRpcResponse,
};
use host::HttpToolBackend;

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("hdm-mcp fatal: {error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    let backend = HttpToolBackend::connect()?;

    for line in stdin.lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }

        let request: JsonRpcRequest = match serde_json::from_str(line) {
            Ok(req) => req,
            Err(error) => {
                let response = JsonRpcResponse::error(
                    JsonRpcId::Null,
                    JsonRpcError::parse_error(error.to_string()),
                );
                write_response(&mut stdout, &response)?;
                continue;
            }
        };

        if request.id.is_none() {
            let _ = handle_notification(&request);
            continue;
        }

        let id = request.id.clone().unwrap_or(JsonRpcId::Null);
        let response = match handle_request(&request, &backend, env!("CARGO_PKG_VERSION")).await {
            Ok(result) => JsonRpcResponse::success(id, result),
            Err(error) => JsonRpcResponse::error(id, error),
        };
        write_response(&mut stdout, &response)?;
    }

    Ok(())
}

fn write_response(stdout: &mut impl Write, response: &JsonRpcResponse) -> Result<(), String> {
    let mut payload = serde_json::to_string(response).map_err(|e| e.to_string())?;
    payload.push('\n');
    stdout
        .write_all(payload.as_bytes())
        .map_err(|e| e.to_string())?;
    stdout.flush().map_err(|e| e.to_string())
}
