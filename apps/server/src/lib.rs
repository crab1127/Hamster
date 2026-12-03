//! 可嵌入的服务端：同一个 crate 既可以被 Tauri 壳在进程内启动，
//! 也可以编译成独立二进制单独部署。

pub mod config;
pub mod router;

pub use config::{ConfigError, ServerConfig};
pub use router::build_router;

use std::{future::Future, io, net::SocketAddr};
use tokio::{net::TcpListener, sync::oneshot};

/// 绑定端口并构造服务，但**不**开始轮询。
///
/// 返回实际监听地址（port = 0 时由系统分配）和 serve future，
/// 调用方自行决定在哪里、哪个 runtime 上跑这个 future。
/// 收到 shutdown 信号后会等现有请求处理完再退出。
pub async fn start(
    config: ServerConfig,
    shutdown_rx: oneshot::Receiver<()>,
) -> io::Result<(SocketAddr, impl Future<Output = io::Result<()>> + 'static)> {
    // 先校验配置，非法 CORS 直接启动失败，而不是静默放开所有来源。
    let app = build_router(&config)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;

    let listener = TcpListener::bind(config.addr()).await?;
    let addr = listener.local_addr()?;

    // axum 0.8 的 WithGracefulShutdown 实现的是 IntoFuture，包一层才能作为 Future 返回。
    let server = async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await
    };

    Ok((addr, server))
}
