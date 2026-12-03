//! 系统托盘。
//!
//! 三项菜单都只做窗口操作或发事件，不在这里判断业务状态：
//! “添加素材”等价于把选择动作交给前端，前端再走 HTTP 扫描。

use tauri::{
    App, AppHandle, Emitter, Manager,
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::commands::TRAY_ADD_ASSETS_EVENT;

const MENU_SHOW: &str = "tray.show";
const MENU_ADD_ASSETS: &str = "tray.add-assets";
const MENU_QUIT: &str = "tray.quit";

pub fn setup(app: &App) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text(MENU_SHOW, "显示主窗口")
        .text(MENU_ADD_ASSETS, "添加素材")
        .separator()
        .text(MENU_QUIT, "退出")
        .build()?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("HDM Assets")
        .menu(&menu)
        // 左键单击用来唤起窗口，右键才弹菜单。
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SHOW => focus_main(app),
            MENU_ADD_ASSETS => {
                focus_main(app);
                // 事件交给前端处理：先选路径，再调 /api/assets/scan。
                let _ = app.emit(TRAY_ADD_ASSETS_EVENT, ());
            }
            MENU_QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main(tray.app_handle());
            }
        });

    // 直接复用应用图标，不额外准备托盘资源。
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

fn focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
