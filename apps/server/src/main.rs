//! 独立部署入口：cargo run -p server（`pnpm pack:server` 会把前端打进二进制）。
//!
//! 启动时会尝试加载**可执行文件同级**的 `.env`（其次当前工作目录），
//! 已在环境里设过的变量不会被覆盖。
//!
//! 网络：`HDM_SERVER_HOST` / `HDM_SERVER_PORT` / `HDM_SERVER_CORS_ORIGIN`
//! 数据：`MEDIAFORGE_APP_DIR` / `MEDIAFORGE_DATA_DIR` / `MEDIAFORGE_DB_PATH` / `MEDIAFORGE_FFMPEG`
//! 前端：`MEDIAFORGE_WEB_DIR`（覆盖嵌入的 SPA）
//! 鉴权：`HDM_AUTH_TOKEN`（Docker / NAS 暴露端口时必设）

use std::path::PathBuf;

use server_lib::{start, ServerConfig};
use tokio::sync::oneshot;
use tracing_subscriber::EnvFilter;

fn init_tracing() {
    // try_init：桌面内嵌时也可能初始化 subscriber，谁先谁生效，不会 panic。
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,server_lib=debug"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}

/// 加载 `.env`：先可执行文件所在目录，再当前工作目录。
///
/// `dotenvy` 默认不覆盖已有环境变量，方便「系统环境 / 启动脚本」优先于文件。
/// 在 tracing 初始化之前调用，这样 `.env` 里的 `RUST_LOG` 也能生效。
fn load_dotenv() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(".env"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let path = cwd.join(".env");
        if !candidates.iter().any(|p| p == &path) {
            candidates.push(path);
        }
    }

    for path in candidates {
        match dotenvy::from_path(&path) {
            Ok(_) => return Some(path),
            Err(dotenvy::Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                eprintln!("warning: failed to load {}: {error}", path.display());
            }
        }
    }
    None
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dotenv_path = load_dotenv();
    init_tracing();
    if let Some(path) = dotenv_path {
        tracing::info!(path = %path.display(), "loaded .env");
    }

    let config = ServerConfig::from_env();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let (addr, server) = start(config, shutdown_rx).await?;

    tracing::info!(%addr, "server listening on http://{addr}");

    tokio::spawn(async move {
        let _ = tokio::signal::ctrl_c().await;
        let _ = shutdown_tx.send(());
    });

    server.await?;
    tracing::info!("server stopped");
    Ok(())
}
