//! 桌面壳的原生命令。
//!
//! - 选路径 / 资源管理器定位 / 系统通知（素材库）
//! - 嵌入式浏览器 WebView（`webview_cmd`）

pub mod capture_cmd;
pub mod webview_cmd;

use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

/// 托盘菜单“添加素材”发给前端的事件名，前端收到后再调 `pick_assets`。
pub const TRAY_ADD_ASSETS_EVENT: &str = "tray://add-assets";

/// 选择模式。前端只能传这两个值，其他值直接报错，避免悄悄回落到文件选择。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickMode {
    Files,
    Folders,
}

impl PickMode {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "files" => Ok(Self::Files),
            "folders" => Ok(Self::Folders),
            other => Err(format!("不支持的选择模式：{other}")),
        }
    }
}

/// 把对话框返回的路径规整成可直接发给服务端的字符串列表。
///
/// - 丢掉空路径与相对路径（服务端只接受可访问的绝对路径）
/// - 去重但保持选择顺序，避免同一个目录被扫两遍
pub fn normalize_picked(paths: impl IntoIterator<Item = PathBuf>) -> Vec<String> {
    let mut result: Vec<String> = Vec::new();
    for path in paths {
        if !path.is_absolute() {
            continue;
        }
        let rendered = path.to_string_lossy().into_owned();
        if rendered.is_empty() || result.iter().any(|item| item == &rendered) {
            continue;
        }
        result.push(rendered);
    }
    result
}

/// 弹出系统文件/目录选择框。用户取消返回空数组，不算错误。
#[tauri::command]
pub async fn pick_assets(app: AppHandle, mode: String) -> Result<Vec<String>, String> {
    let mode = PickMode::parse(&mode)?;

    // `blocking_pick_*` 会阻塞调用线程，不能在 async runtime 或主线程上跑。
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file();
        let picked = match mode {
            PickMode::Files => dialog.set_title("选择素材文件").blocking_pick_files(),
            PickMode::Folders => dialog.set_title("选择素材文件夹").blocking_pick_folders(),
        };
        let paths: Vec<PathBuf> = picked
            .unwrap_or_default()
            .into_iter()
            .filter_map(|file| file.into_path().ok())
            .collect();
        normalize_picked(paths)
    })
    .await
    .map_err(|error| format!("打开选择框失败：{error}"))?;

    Ok(picked)
}

/// 在系统文件管理器里定位指定文件（素材详情的“打开所在目录”）。
#[tauri::command]
pub async fn reveal_path(app: AppHandle, path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if target.as_os_str().is_empty() {
        return Err("路径不能为空".to_string());
    }
    if !target.exists() {
        return Err(format!("路径不存在：{path}"));
    }
    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|error| format!("打开所在目录失败：{error}"))
}

/// 用系统默认程序打开文件（素材预览对「浏览器解不了的格式」的兜底路径）。
#[tauri::command]
pub async fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if target.as_os_str().is_empty() {
        return Err("路径不能为空".to_string());
    }
    if !target.exists() {
        return Err(format!("路径不存在：{path}"));
    }
    app.opener()
        .open_path(target.to_string_lossy().to_string(), None::<&str>)
        .map_err(|error| format!("打开文件失败：{error}"))
}

/// 发系统通知。Windows 开发模式下可能不弹，失败只回报错误，不影响主流程。
#[tauri::command]
pub async fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    if title.trim().is_empty() {
        return Err("通知标题不能为空".to_string());
    }
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|error| format!("发送通知失败：{error}"))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    /// 用临时目录拼绝对路径，测试不依赖具体平台。
    fn absolute(name: &str) -> PathBuf {
        std::env::temp_dir().join(name)
    }

    fn rendered(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn parse_mode_rejects_unknown_value() {
        assert!(PickMode::parse("files").is_ok());
        assert!(PickMode::parse("folders").is_ok());
        assert!(PickMode::parse("").is_err());
        assert!(PickMode::parse("dirs").is_err());
    }

    #[test]
    fn cancel_returns_empty() {
        assert!(normalize_picked(Vec::<PathBuf>::new()).is_empty());
    }

    #[test]
    fn keeps_order_and_drops_duplicates() {
        let b = absolute("b.png");
        let a = absolute("a.png");
        let picked = normalize_picked([b.clone(), a.clone(), b.clone()]);
        assert_eq!(picked, vec![rendered(&b), rendered(&a)]);
    }

    #[test]
    fn drops_relative_and_empty_paths() {
        let ok = absolute("ok.png");
        let picked = normalize_picked([PathBuf::from("relative/dir"), PathBuf::new(), ok.clone()]);
        assert_eq!(picked, vec![rendered(&ok)]);
    }
}
