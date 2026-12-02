//! 独立部署入口：cargo run -p server
//! 可用 HDM_SERVER_HOST / HDM_SERVER_PORT / HDM_SERVER_CORS_ORIGIN 覆盖配置。

use server_lib::{start, ServerConfig};
use tokio::sync::oneshot;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = ServerConfig::from_env();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let (addr, server) = start(config, shutdown_rx).await?;

    println!("server listening on http://{addr}");

    tokio::spawn(async move {
        let _ = tokio::signal::ctrl_c().await;
        let _ = shutdown_tx.send(());
    });

    server.await?;
    println!("server stopped");
    Ok(())
}
