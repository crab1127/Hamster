//! 主窗口按需创建 / 销毁。
//!
//! 启动默认不建 WebView（省内存）；托盘、单实例、`--show` 再 `show_main_window`。
//! 关窗走 `destroy`，回到无窗口常驻（由 `ExitRequested` 阻止进程退出）。

use tauri::{
    AppHandle, Manager, WebviewUrl,
    webview::WebviewWindowBuilder,
};

pub const MAIN_LABEL: &str = "main";

/// 若主窗已在则显示并聚焦；否则按产品默认尺寸新建。
pub fn show_main_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return Ok(());
    }

    let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("index.html".into()))
        .title("仓鼠")
        .inner_size(1200.0, 800.0)
        .min_inner_size(960.0, 640.0)
        .center()
        .decorations(false)
        .shadow(true);
    // drag_and_drop 只在 Windows 的窗口构建器上提供；Linux / macOS 默认就能拖入。
    #[cfg(windows)]
    let builder = builder.drag_and_drop(true);

    let window = builder.build()?;
    let _ = window.set_focus();
    Ok(())
}

/// 关闭嵌入浏览器子 WebView / OAuth 弹窗，再销毁主窗以释放 WebView2。
pub fn destroy_main_window(app: &AppHandle) {
    close_shell_children(app);
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.destroy();
    }
}

fn close_shell_children(app: &AppHandle) {
    let webview_labels: Vec<String> = app
        .webviews()
        .keys()
        .filter(|label| label.starts_with("embedded-webview-"))
        .cloned()
        .collect();
    for label in webview_labels {
        if let Some(webview) = app.get_webview(&label) {
            let _ = webview.close();
        }
    }

    let popup_labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|label| label.starts_with("oauth-popup-"))
        .cloned()
        .collect();
    for label in popup_labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    }
}

/// 命令行或环境是否要求后台启动（不起主窗）。
pub fn wants_background() -> bool {
    if std::env::var_os("HDM_BACKGROUND").is_some() {
        return true;
    }
    std::env::args().any(|arg| arg == "--background")
}

/// 交互启动或显式 `--show` / `HDM_SHOW_ON_START` 时出窗。
pub fn wants_show_on_start() -> bool {
    if wants_background() {
        return false;
    }
    if std::env::var_os("HDM_SHOW_ON_START").is_some() {
        return true;
    }
    if std::env::args().any(|arg| arg == "--show") {
        return true;
    }
    // 默认：用户双击应用 → 出界面；开机自启 / MCP 拉起会带 --background。
    true
}
