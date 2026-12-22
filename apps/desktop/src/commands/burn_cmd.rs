//! Burn 爬虫宿主能力（desktop 注入）。
//!
//! 把 `hdm-burn::BurnHost` 的能力落到桌面壳：
//! - `request`：reqwest 发原始 HTTP，body 用 base64 跨界。
//! - `webget`：开一个隐藏 Tauri WebView 加载目标页，页面加载完成后延迟一小段
//!   取 `document.documentElement.outerHTML` 与 `document.cookie`，经一次性 command 回传。
//! - `set_cookie`：进程内共享 cookie。
//! - `random_bytes` / `log`：CSPRNG 与日志。
//!
//! 应用层不写业务规则：爬虫逻辑全在 JS bundle 里，这里只提供能力。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use hdm_burn::BurnHost;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri::webview::PageLoadEvent;
use tokio::sync::{OnceCell, oneshot};
use uuid::Uuid;

/// cookie、webget 等待表与 Runner 缓存，进程内共享。
pub struct BurnRuntimeState {
    pub cookie: Mutex<String>,
    pending: Mutex<HashMap<String, oneshot::Sender<WebgetPayload>>>,
    runner: OnceCell<Arc<hdm_burn::Runner>>,
}

impl Default for BurnRuntimeState {
    fn default() -> Self {
        Self {
            cookie: Mutex::new(String::new()),
            pending: Mutex::new(HashMap::new()),
            runner: OnceCell::new(),
        }
    }
}

#[derive(Debug, Clone)]
struct WebgetPayload {
    html: String,
    url: String,
    cookies: String,
    error: Option<String>,
}

/// 调用方持有的宿主对象：实现 BurnHost trait。
pub struct DesktopBurnHost {
    app: AppHandle,
    client: reqwest::Client,
}

impl DesktopBurnHost {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
        }
    }
}

#[async_trait]
impl BurnHost for DesktopBurnHost {
    async fn request(&self, req_json: String) -> Result<String, String> {
        let req: Value =
            serde_json::from_str(&req_json).map_err(|e| format!("bad request json: {e}"))?;
        let url = req["url"].as_str().unwrap_or("");
        let method = req["method"].as_str().unwrap_or("GET");
        let timeout_ms = req["timeout"].as_u64().unwrap_or(30_000);

        let mut builder = self.client.request(
            method
                .parse::<reqwest::Method>()
                .unwrap_or(reqwest::Method::GET),
            url,
        );

        if let Some(headers) = req["headers"].as_object() {
            for (k, v) in headers {
                if let Some(s) = v.as_str() {
                    builder = builder.header(k, s);
                }
            }
        }

        if let Some(body) = req["body"].as_str() {
            let bytes = if req["bodyBase64"].as_bool().unwrap_or(false) {
                B64.decode(body).map_err(|e| format!("bad body base64: {e}"))?
            } else {
                body.as_bytes().to_vec()
            };
            builder = builder.body(bytes);
        }

        builder = builder.timeout(Duration::from_millis(timeout_ms.max(1)));

        let resp = builder
            .send()
            .await
            .map_err(|e| format!("request failed: {e}"))?;
        let status = resp.status().as_u16();
        let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
        let final_url = resp.url().to_string();

        let mut headers = Map::new();
        let hm = resp.headers().clone();
        for (name, value) in hm.iter() {
            if let Ok(s) = value.to_str() {
                headers.insert(name.as_str().to_string(), json!(s));
            }
        }
        let set_cookies: Vec<String> = hm
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok().map(|s| s.to_string()))
            .collect();
        if !set_cookies.is_empty() {
            headers.insert("set-cookie".to_string(), json!(set_cookies));
        }

        let bytes = resp.bytes().await.map_err(|e| format!("read body failed: {e}"))?;
        let body_b64 = B64.encode(&bytes);

        Ok(json!({
            "status": status,
            "statusText": status_text,
            "headers": headers,
            "body": body_b64,
            "url": final_url,
        })
        .to_string())
    }

    async fn webget(&self, url: String, opts_json: String) -> Result<String, String> {
        let wait_ms = serde_json::from_str::<Value>(&opts_json)
            .ok()
            .and_then(|v| v.get("wait").and_then(|x| x.as_u64()))
            .unwrap_or(1200);

        let label = format!("burn-webget-{}", Uuid::new_v4().as_simple());
        let (tx, rx) = oneshot::channel::<WebgetPayload>();
        {
            let state = self.app.state::<BurnRuntimeState>();
            state
                .pending
                .lock()
                .map_err(|e| e.to_string())?
                .insert(label.clone(), tx);
        }

        let app_for_load = self.app.clone();
        let label_for_load = label.clone();
        let parsed: tauri::Url = url.parse().map_err(|e: url::ParseError| e.to_string())?;

        let window = WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::External(parsed))
            .visible(false)
            .on_page_load(move |webview, payload| {
                if payload.event() != PageLoadEvent::Finished {
                    return;
                }
                // 页面 load 完成后再等 wait_ms 让 SPA 渲染，再取 HTML / cookie。
                let script = format!(
                    r#"setTimeout(function(){{
                      var p;
                      try {{
                        p = {{
                          label: {label:?},
                          html: document.documentElement.outerHTML,
                          url: location.href,
                          cookies: document.cookie || "",
                          error: null
                        }};
                      }} catch (e) {{
                        p = {{ label: {label:?}, html: "", url: "", cookies: "", error: String(e) }};
                      }}
                      window.__TAURI__.core.invoke("burn_webview_result", p);
                    }}, {wait_ms});"#,
                    label = label_for_load,
                    wait_ms = wait_ms,
                );
                if let Err(err) = webview.eval(&script) {
                    let app = app_for_load.clone();
                    let label = label_for_load.clone();
                    tauri::async_runtime::spawn(async move {
                        deliver_result(
                            &app,
                            label,
                            WebgetPayload {
                                html: String::new(),
                                url: String::new(),
                                cookies: String::new(),
                                error: Some(format!("eval failed: {err}")),
                            },
                        );
                    });
                }
            })
            .build()
            .map_err(|e| format!("create burn webview failed: {e}"))?;

        // 总超时 20s，防页面永不回传。
        let result = tokio::time::timeout(Duration::from_secs(20), async {
            rx.await.map_err(|_| "webview result channel closed".to_string())
        })
        .await
        .map_err(|_| "webget timeout".to_string())??;

        let _ = window.close();

        if let Some(err) = result.error {
            return Err(err);
        }
        if !result.cookies.is_empty() {
            if let Ok(mut guard) = self.app.state::<BurnRuntimeState>().cookie.lock() {
                *guard = result.cookies.clone();
            }
        }

        Ok(json!({
            "html": result.html,
            "url": result.url,
            "cookies": result.cookies,
        })
        .to_string())
    }

    fn set_cookie(&self, cookie: String) {
        if let Ok(mut guard) = self.app.state::<BurnRuntimeState>().cookie.lock() {
            *guard = cookie;
        }
    }

    fn random_bytes(&self, length: usize) -> Vec<u8> {
        let mut buf = vec![0u8; length];
        if getrandom::fill(&mut buf).is_err() {
            let seed = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(1);
            for (i, b) in buf.iter_mut().enumerate() {
                *b = (seed.wrapping_mul(6364136223846793005).wrapping_add(i as u64) >> 33) as u8;
            }
        }
        buf
    }

    fn log(&self, level: &str, message: String) {
        match level {
            "error" => eprintln!("[burn:error] {message}"),
            "warn" => eprintln!("[burn:warn] {message}"),
            _ => println!("[burn:{level}] {message}"),
        }
    }
}

/// 把 webview 回传的结果投递给等待中的 webget future。
fn deliver_result(app: &AppHandle, label: String, payload: WebgetPayload) {
    if let Some(tx) = app
        .state::<BurnRuntimeState>()
        .pending
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&label))
    {
        let _ = tx.send(payload);
    }
}

/// 由临时 webview 内的 JS 调用，回传 HTML / cookie。
#[tauri::command]
pub fn burn_webview_result(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    html: String,
    url: String,
    cookies: String,
    error: Option<String>,
) {
    // 只接受无头抓取页自己回传，且 label 必须与调用方一致；其它 webview 一律忽略
    let caller_label = caller.label();
    if caller_label != label || !caller_label.starts_with("burn-webget-") {
        eprintln!(
            "[HDM] ignored burn_webview_result from unauthorized caller: {caller_label} (label={label})"
        );
        return;
    }
    deliver_result(
        &app,
        label,
        WebgetPayload {
            html,
            url,
            cookies,
            error,
        },
    );
}

/// 统一入口：执行一个 burn 方法，返回 JSON 文本。
/// Runner 缓存在 State 里，只加载一次 bundle；cookie 每次调用注入。
#[tauri::command]
pub async fn burn_invoke(
    caller: tauri::Webview,
    app: AppHandle,
    method: String,
    args: String,
    state: tauri::State<'_, BurnRuntimeState>,
) -> Result<String, String> {
    crate::commands::ensure_main_caller(&caller)?;
    let runner = state
        .runner
        .get_or_try_init(|| async {
            let host = Arc::new(DesktopBurnHost::new(app.clone()));
            hdm_burn::Runner::new(host).await.map(Arc::new)
        })
        .await
        .map_err(|e| e.to_string())?;
    runner.invoke(&method, &args).await
}

/// 读取当前共享 cookie（调试 / 前端展示用）。
#[tauri::command]
pub fn burn_get_cookie(caller: tauri::Webview, app: AppHandle) -> Result<String, String> {
    crate::commands::ensure_main_caller(&caller)?;
    Ok(app
        .state::<BurnRuntimeState>()
        .cookie
        .lock()
        .map_err(|e| e.to_string())?
        .clone())
}
