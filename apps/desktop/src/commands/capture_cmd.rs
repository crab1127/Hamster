//! 嵌入式 WebView 可见区截图（PNG）。
//!
//! Windows 走 WebView2 `CapturePreview`；其它平台暂未实现。
//! 整页拼接 / 区域裁切在主窗前端完成，这里只提供「当前视口」一帧。

use std::sync::mpsc;

use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn capture_webview_png(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
) -> Result<String, String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;

    tauri::async_runtime::spawn_blocking(move || capture_viewport_blocking(webview))
        .await
        .map_err(|e| format!("截图任务失败：{e}"))?
}

fn capture_viewport_blocking(webview: tauri::Webview) -> Result<String, String> {
    #[cfg(windows)]
    {
        capture_windows(webview)
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
        Err("当前平台暂不支持嵌入页截图".to_string())
    }
}

#[cfg(windows)]
fn capture_windows(webview: tauri::Webview) -> Result<String, String> {
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::IStream;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;

    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();

    webview
        .with_webview(move |platform| {
            unsafe {
                let controller = platform.controller();
                let core = match controller.CoreWebView2() {
                    Ok(v) => v,
                    Err(e) => {
                        let _ = tx.send(Err(format!("获取 WebView2 失败：{e}")));
                        return;
                    }
                };

                let stream: IStream = match CreateStreamOnHGlobal(HGLOBAL::default(), true) {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = tx.send(Err(format!("创建截图缓冲失败：{e}")));
                        return;
                    }
                };
                let stream_for_read = stream.clone();
                let tx2 = tx.clone();

                let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                    let out = match result {
                        Ok(()) => read_hglobal_png(&stream_for_read),
                        Err(e) => Err(format!("CapturePreview 失败：{e}")),
                    };
                    let _ = tx2.send(out);
                    Ok(())
                }));

                if let Err(e) = core.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                    &stream,
                    &handler,
                ) {
                    let _ = tx.send(Err(format!("发起截图失败：{e}")));
                }
            }
        })
        .map_err(|e| format!("访问 WebView 失败：{e}"))?;

    let bytes = rx
        .recv_timeout(std::time::Duration::from_secs(15))
        .map_err(|_| "截图超时".to_string())??;

    if bytes.len() < 8 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("截图结果不是有效 PNG".to_string());
    }

    Ok(B64.encode(bytes))
}

#[cfg(windows)]
fn read_hglobal_png(stream: &windows::Win32::System::Com::IStream) -> Result<Vec<u8>, String> {
    use windows::Win32::System::Com::StructuredStorage::GetHGlobalFromStream;
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    unsafe {
        let hglobal = GetHGlobalFromStream(stream).map_err(|e| format!("获取截图缓冲失败：{e}"))?;
        let size = GlobalSize(hglobal);
        if size == 0 {
            return Err("截图为空".to_string());
        }
        if size > 64 * 1024 * 1024 {
            return Err("截图过大".to_string());
        }

        let ptr = GlobalLock(hglobal);
        if ptr.is_null() {
            return Err("锁定截图缓冲失败".to_string());
        }
        let slice = std::slice::from_raw_parts(ptr as *const u8, size);
        let bytes = slice.to_vec();
        let _ = GlobalUnlock(hglobal);
        Ok(bytes)
    }
}
