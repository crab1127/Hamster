//! Tauri 只是桌面壳：不含业务逻辑，只负责在进程内启动服务端并把地址交给前端。
//! 前端所有数据请求都直接走 HTTP 到服务端，以后服务端可以原样单独部署。

use std::{net::SocketAddr, sync::Mutex};

use server_lib::{ServerConfig, start};
use tauri::{Manager, RunEvent, State};
use tokio::sync::{OnceCell, oneshot};

mod commands;
mod tray;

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
                .ok_or_else(|| "服务端地址已失效，请重启应用".to_string())?;
            let addr = receiver
                .await
                .map_err(|_| "服务端启动失败，请查看日志".to_string())?;
            Ok::<String, String>(format!("http://{addr}"))
        })
        .await
        .cloned()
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
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(ServerState {
            addr_rx: Mutex::new(Some(ready_rx)),
            shutdown_tx: Mutex::new(Some(shutdown_tx)),
            url: OnceCell::new(),
        })
        .invoke_handler(tauri::generate_handler![
            get_server_url,
            commands::pick_assets,
            commands::reveal_path,
            commands::open_path,
            commands::notify,
            commands::webview_cmd::eval_in_webview,
            commands::capture_cmd::capture_webview_png,
            commands::webview_cmd::set_embedded_webview_muted,
            commands::webview_cmd::emit_new_window,
            commands::webview_cmd::create_embedded_webview,
            commands::webview_cmd::navigate_embedded_webview,
            commands::webview_cmd::show_embedded_webview,
            commands::webview_cmd::resize_embedded_webview,
            commands::webview_cmd::hide_embedded_webview,
            commands::webview_cmd::close_embedded_webview,
        ])
        .setup(|app| {
            // 托盘创建失败不应该拦住主窗口，记日志继续。
            if let Err(error) = tray::setup(app) {
                eprintln!("failed to setup tray: {error}");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            // 服务端内部顺序：先停监控，再停 worker，最后关连接池。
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
