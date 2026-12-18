//! Tauri 只是桌面壳：不含业务逻辑，只负责在进程内启动服务端并把地址交给前端。
//! 前端所有数据请求都直接走 HTTP 到服务端，以后服务端可以原样单独部署。
//!
//! 常驻多库（D-093）：壳**不再有切库命令**。启动时按“最近打开的库”拉起唯一一个
//! 内嵌服务，之后换库只是前端换请求前缀 `/{library_id}/api/...`。
//!
//! 无窗常驻：启动可不建主 WebView；托盘 / 单实例 / `--show` 按需建窗；
//! 关窗 `destroy` 后进程靠 `ExitRequested` 继续活着，服务与托盘仍在。

use std::{fs, path::PathBuf, sync::Mutex};

use server_lib::{start, ServerConfig};
use tauri::{Manager, RunEvent, State, WindowEvent};
use tokio::sync::oneshot;

mod commands;
mod tray;
mod window;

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

/// 把实际绑定地址写到 `{app_dir}/server_url`，供 MCP / 扩展优先读取。
fn write_server_url_file(app_dir: &std::path::Path, url: &str) {
    let path = app_dir.join("server_url");
    if let Err(error) = fs::write(&path, url) {
        eprintln!("failed to write {}: {error}", path.display());
    }
}

/// 启动一个内嵌服务并等它完成端口绑定。
///
/// 只传 `app_dir`：打开哪些库由全局注册表决定，壳不再替服务挑「启动库」。
/// 一个库都没登记时服务照常起来，前端会落到 `/init` 引导建库。
async fn spawn_server(app_dir: PathBuf) -> Result<RunningServer, String> {
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let config = ServerConfig::embedded_library(app_dir.clone());
    let (addr, server) = start(config, shutdown_rx)
        .await
        .map_err(|error| format!("服务端启动失败: {error}"))?;
    let url = format!("http://{addr}");
    write_server_url_file(&app_dir, &url);
    let join = tauri::async_runtime::spawn(async move {
        if let Err(error) = server.await {
            eprintln!("server error: {error}");
        }
    });
    Ok(RunningServer {
        shutdown: shutdown_tx,
        url,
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

    // single-instance 必须第一个注册，避免其它插件抢到第二次启动。
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(
        |app, _args, _cwd| {
            if let Err(error) = window::show_main_window(app) {
                eprintln!("single-instance: show main failed: {error}");
            }
        },
    ));

    builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            // 开机自启只起服务+托盘，不弹主窗。
            Some(vec!["--background".into()]),
        ))
        .manage(ServerState {
            current: Mutex::new(None),
        })
        .manage(commands::burn_cmd::BurnRuntimeState::default())
        .invoke_handler(tauri::generate_handler![
            get_server_url,
            commands::burn_cmd::burn_invoke,
            commands::burn_cmd::burn_webview_result,
            commands::burn_cmd::burn_get_cookie,
            commands::pick_assets,
            commands::reveal_path,
            commands::open_path,
            commands::notify,
            commands::resolve_mcp_command,
            commands::resolve_extension_dir,
            commands::reveal_extension_dir,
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
            // 启动时就把服务起好：`get_server_url` 只读状态，不再等 oneshot。
            let state = app.state::<ServerState>();
            match tauri::async_runtime::block_on(spawn_server(app_dir.clone())) {
                Ok(server) => {
                    if let Ok(mut guard) = state.current.lock() {
                        *guard = Some(server);
                    }
                }
                Err(error) => eprintln!("failed to start server: {error}"),
            }

            if let Err(error) = tray::setup(app) {
                eprintln!("failed to setup tray: {error}");
            }

            if window::wants_show_on_start() {
                if let Err(error) = window::show_main_window(app.handle()) {
                    eprintln!("failed to show main window on start: {error}");
                }
            }

            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            // 最后一窗关掉时 code 为 None：拦住退出，保持服务+托盘。
            if code.is_none() {
                api.prevent_exit();
            }
        }
        RunEvent::WindowEvent { label, event, .. } => {
            if label == window::MAIN_LABEL {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    window::destroy_main_window(app);
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                if let Err(error) = window::show_main_window(app) {
                    eprintln!("reopen: show main failed: {error}");
                }
            }
        }
        RunEvent::Exit => {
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
        _ => {}
    });
}
