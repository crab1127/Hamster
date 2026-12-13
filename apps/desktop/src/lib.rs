//! Tauri 只是桌面壳：不含业务逻辑，只负责在进程内启动服务端并把地址交给前端。
//! 前端所有数据请求都直接走 HTTP 到服务端，以后服务端可以原样单独部署。
//!
//! 常驻多库（D-093）：壳**不再有切库命令**。启动时按“最近打开的库”拉起唯一一个
//! 内嵌服务，之后换库只是前端换请求前缀 `/{library_id}/api/...`。

use std::{path::PathBuf, sync::Mutex};

use server_lib::{start, ServerConfig};
use tauri::{Manager, RunEvent, State};
use tokio::sync::oneshot;

mod commands;
mod tray;

/// 一个正在运行的内嵌服务。
struct RunningServer {
    shutdown: oneshot::Sender<()>,
    url: String,
    #[allow(dead_code)]
    join: tauri::async_runtime::JoinHandle<()>,
}

struct ServerState {
    /// 进程内唯一的服务端。
    current: Mutex<Option<RunningServer>>,
}

/// 平台默认数据目录：`ServerConfig::default()` 的 `data_dir` 就是它。
fn default_app_dir() -> PathBuf {
    ServerConfig::default().data_dir
}

/// 启动一个内嵌服务并等它完成端口绑定。
///
/// 只传 `app_dir`：打开哪些库由全局注册表决定，壳不再替服务挑「启动库」。
/// 一个库都没登记时服务照常起来，前端会落到 `/init` 引导建库。
async fn spawn_server(app_dir: PathBuf) -> Result<RunningServer, String> {
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let config = ServerConfig::embedded_library(app_dir);
    let (addr, server) = start(config, shutdown_rx)
        .await
        .map_err(|error| format!("服务端启动失败: {error}"))?;
    let join = tauri::async_runtime::spawn(async move {
        if let Err(error) = server.await {
            eprintln!("server error: {error}");
        }
    });
    Ok(RunningServer {
        shutdown: shutdown_tx,
        url: format!("http://{addr}"),
        join,
    })
}

#[tauri::command]
async fn get_server_url(state: State<'_, ServerState>) -> Result<String, String> {
    let guard = state
        .current
        .lock()
        .map_err(|_| "服务端状态锁被污染".to_string())?;
    match guard.as_ref() {
        Some(server) => Ok(server.url.clone()),
        None => Err("服务端正在启动，请稍后重试".to_string()),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_dir = default_app_dir();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(ServerState {
            current: Mutex::new(None),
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
        .setup(move |app| {
            // 启动时就把服务起好：`get_server_url` 只读状态，不再等 oneshot，
            // 切库重启后也能立刻返回新地址。
            let state = app.state::<ServerState>();
            match tauri::async_runtime::block_on(spawn_server(app_dir.clone())) {
                Ok(server) => {
                    if let Ok(mut guard) = state.current.lock() {
                        *guard = Some(server);
                    }
                }
                Err(error) => eprintln!("failed to start server: {error}"),
            }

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
            if let Some(server) = app
                .state::<ServerState>()
                .current
                .lock()
                .ok()
                .and_then(|mut guard| guard.take())
            {
                let _ = server.shutdown.send(());
            }
        }
    });
}
