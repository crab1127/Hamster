//! Tauri 只是桌面壳：不含业务逻辑，只负责在进程内启动服务端并把地址交给前端。
//! 前端所有数据请求都直接走 HTTP 到服务端，以后服务端可以原样单独部署。

use std::{net::SocketAddr, sync::Mutex};

use server_lib::{start, ServerConfig};
use tauri::{Manager, RunEvent, State};
use tokio::sync::{oneshot, OnceCell};

struct ServerState {
    /// 服务端绑定完成后才拿到地址，前端通过 get_server_url 等待它。
    addr_rx: Mutex<Option<oneshot::Receiver<SocketAddr>>>,
    /// 窗口退出时通知服务端优雅关闭。
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    /// 地址只解析一次，后续调用直接复用。
    url: OnceCell<String>,
}

#[tauri::command]
async fn get_server_url(state: State<'_, ServerState>) -> Result<String, String> {
    state
        .url
        .get_or_try_init(|| async {
            let receiver = state
                .addr_rx
                .lock()
                .map_err(|e| e.to_string())?
                .take()
                .ok_or_else(|| "server address is no longer available".to_string())?;
            let addr = receiver
                .await
                .map_err(|_| "server failed to start".to_string())?;
            Ok::<String, String>(format!("http://{addr}"))
        })
        .await
        .map(String::clone)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let (ready_tx, ready_rx) = oneshot::channel::<SocketAddr>();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    // 服务端跑在 Tauri 自己的 async runtime 上，不阻塞主窗口。
    tauri::async_runtime::spawn(async move {
        match start(ServerConfig::embedded(), shutdown_rx).await {
            Ok((addr, server)) => {
                let _ = ready_tx.send(addr);
                if let Err(error) = server.await {
                    eprintln!("server error: {error}");
                }
            }
            Err(error) => eprintln!("failed to start server: {error}"),
        }
    });

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(ServerState {
            addr_rx: Mutex::new(Some(ready_rx)),
            shutdown_tx: Mutex::new(Some(shutdown_tx)),
            url: OnceCell::new(),
        })
        .invoke_handler(tauri::generate_handler![get_server_url])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(tx) = app
                .state::<ServerState>()
                .shutdown_tx
                .lock()
                .ok()
                .and_then(|mut guard| guard.take())
            {
                let _ = tx.send(());
            }
        }
    });
}
