//! 独立部署入口：cargo run -p server
//! 可用 HDM_SERVER_HOST / HDM_SERVER_PORT / HDM_SERVER_CORS_ORIGIN 覆盖网络配置，
//! 用 MEDIAFORGE_DATA_DIR / MEDIAFORGE_DB_PATH / MEDIAFORGE_FFMPEG 覆盖数据与 sidecar 路径。

use server_lib::{start, ServerConfig};
use tokio::sync::oneshot;
use tracing_subscriber::EnvFilter;

fn init_tracing() {
    // try_init：桌面内嵌时也可能初始化 subscriber，谁先谁生效，不会 panic。
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,server_lib=debug"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    init_tracing();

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
