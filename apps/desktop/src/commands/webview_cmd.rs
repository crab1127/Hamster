//! 主窗口内嵌入式 WebView：create / navigate / resize / show / hide / close / eval / mute。
//!
//! - 注入初始化脚本：同步地址栏、拦截 target=_blank、标签静音；嗅探浮层 release 编进脚本，debug 在 page load 从 `generated/sniff-overlay.js` 热加载。
//! - `on_new_window`：OAuth / 带尺寸 popup → 独立窗；其余 → 前端新 Tab。
//! - **整页跳转登录**：业务页 `on_navigation` 命中 OAuth 提供商时拦下导航，改开登录弹窗；
//!   成功关窗后 `oauth-login-finished` 通知原 Tab 刷新。
//! - 切模块只 hide/show，关 Tab 才 close。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewUrl};
use uuid::Uuid;

/// 弹窗关闭后需要刷新的嵌入式 webview label（整页拦截场景）。
type SourceWebviewLabel = Option<String>;

fn is_http_url(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn should_open_as_popup(url: &tauri::Url, features: &NewWindowFeatures) -> bool {
    let href = url.as_str();
    if href == "about:blank" {
        return true;
    }
    // 仅 http(s) 允许进弹窗；file:/ms-*: 等自定义协议一律拒绝
    if !is_http_url(url) {
        return false;
    }
    if features.size().is_some() {
        return true;
    }
    is_oauth_login_url(url)
}

fn is_oauth_login_url(url: &tauri::Url) -> bool {
    if !is_http_url(url) {
        return false;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let full = url.as_str().to_ascii_lowercase();

    if host.is_empty() {
        return false;
    }

    if host.contains("open.weixin.qq.com")
        || host.contains("open.weixin.qq")
        || (host.contains("wx.qq.com") && url.path().to_ascii_lowercase().contains("connect"))
    {
        return true;
    }

    if host.contains("accounts.google.com")
        || host.contains("login.microsoftonline.com")
        || host.contains("login.live.com")
        || host.contains("appleid.apple.com")
        || host.contains("passport.alibaba.com")
        || host.contains("login.taobao.com")
        || host.contains("auth.alipay.com")
        || host.contains("passport.jd.com")
        || host.contains("graph.qq.com")
        || host.contains("open.douyin.com")
        || host.contains("passport.bilibili.com")
    {
        return true;
    }

    // 通用 OAuth 授权端点：必须同时带 response_type 与 client_id/appid 才判定，
    // 不再只看路径里的 /oauth、/authorize，避免误伤普通页面。
    if full.contains("response_type=") && (full.contains("client_id=") || full.contains("appid=")) {
        return true;
    }

    false
}

fn is_oauth_provider_host(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host.contains("open.weixin.qq.com")
        || host.contains("accounts.google.com")
        || host.contains("login.microsoftonline.com")
        || host.contains("login.live.com")
        || host.contains("appleid.apple.com")
        || host.contains("passport.alibaba.com")
        || host.contains("login.taobao.com")
        || host.contains("auth.alipay.com")
        || host.contains("passport.jd.com")
        || host.contains("graph.qq.com")
        || host.contains("open.douyin.com")
        || host.contains("passport.bilibili.com")
        || (host.contains("wx.qq.com") && url.path().to_ascii_lowercase().contains("connect"))
}

fn has_oauth_callback_params(url: &tauri::Url) -> bool {
    for (k, _) in url.query_pairs() {
        match k.to_ascii_lowercase().as_str() {
            "code" | "auth_code" | "ticket" | "oauth_token" | "access_token" | "id_token" => {
                return true;
            }
            _ => {}
        }
    }
    false
}

fn oauth_popup_init_script() -> &'static str {
    r#"
(function () {
  if (window.__HDM_OAUTH_POPUP__) return;
  window.__HDM_OAUTH_POPUP__ = true;
  var nativeClose = window.close.bind(window);
  window.close = function () {
    try { nativeClose(); } catch (e) {}
    setTimeout(function () {
      try { location.replace('about:blank?hdm-oauth-done=1'); } catch (e2) {}
    }, 50);
  };
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (tries > 60) { clearInterval(timer); return; }
    try {
      // 只认标题里的完成态；整页文案常含“登录成功后将跳转”等说明文字，会误关闭。
      // 仍在输入密码/验证码的页面也不算完成。
      if (document.querySelector && document.querySelector('input[type="password"]')) return;
      var t = document.title || '';
      if (/^(登录成功|授权成功|已授权|已确认登录|扫码成功)/.test(t) ||
          /(登录|授权|扫码)成功/.test(t)) {
        clearInterval(timer);
        window.close();
      }
    } catch (e) {}
  }, 500);
})();
"#
}

fn schedule_oauth_popup_close(
    app: AppHandle,
    label: String,
    closing: Arc<AtomicBool>,
    delay_ms: u64,
    source_webview: SourceWebviewLabel,
) {
    if closing.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.close();
        }
        // 整页拦截：Cookie 多半已写入共享配置，通知原 Tab 刷新登录态
        if let Some(source) = source_webview {
            let _ = app.emit(
                "oauth-login-finished",
                serde_json::json!({ "label": source }),
            );
        }
    });
}

/// `window.open` 带 features：about:blank + 复用 opener 环境。
fn create_oauth_popup(
    app: &AppHandle,
    features: NewWindowFeatures,
) -> Result<tauri::WebviewWindow, String> {
    let need_default_size = features.size().is_none();
    create_oauth_popup_inner(
        app,
        OAuthPopupStart::WithFeatures {
            features,
            need_default_size,
        },
        None,
    )
}

/// 整页跳转拦截：直接打开目标登录 URL。
fn create_oauth_popup_from_url(
    app: &AppHandle,
    url: &str,
    source_webview: SourceWebviewLabel,
) -> Result<tauri::WebviewWindow, String> {
    create_oauth_popup_inner(app, OAuthPopupStart::WithUrl(url.to_string()), source_webview)
}

enum OAuthPopupStart {
    WithFeatures {
        features: NewWindowFeatures,
        need_default_size: bool,
    },
    WithUrl(String),
}

fn create_oauth_popup_inner(
    app: &AppHandle,
    start_kind: OAuthPopupStart,
    source_webview: SourceWebviewLabel,
) -> Result<tauri::WebviewWindow, String> {
    let label = format!("oauth-popup-{}", Uuid::new_v4().as_simple());

    let (start_url, already_on_provider, apply_features, need_default_size) = match start_kind {
        OAuthPopupStart::WithFeatures {
            features,
            need_default_size,
        } => {
            let blank: tauri::Url = "about:blank"
                .parse()
                .map_err(|e: url::ParseError| e.to_string())?;
            (
                WebviewUrl::External(blank),
                false,
                Some(features),
                need_default_size,
            )
        }
        OAuthPopupStart::WithUrl(href) => {
            let parsed: tauri::Url = href.parse().map_err(|e: url::ParseError| e.to_string())?;
            let on_provider = is_oauth_provider_host(&parsed) || is_oauth_login_url(&parsed);
            (WebviewUrl::External(parsed), on_provider, None, true)
        }
    };

    let seen_provider = Arc::new(AtomicBool::new(already_on_provider));
    let closing = Arc::new(AtomicBool::new(false));
    let source = Arc::new(Mutex::new(source_webview));

    let app_nav = app.clone();
    let label_nav = label.clone();
    let closing_nav = Arc::clone(&closing);
    let source_nav = Arc::clone(&source);

    let app_load = app.clone();
    let label_load = label.clone();
    let seen_load = Arc::clone(&seen_provider);
    let closing_load = Arc::clone(&closing);
    let source_load = Arc::clone(&source);

    let mut builder = WebviewWindowBuilder::new(app, &label, start_url)
        .title("登录")
        .resizable(true)
        .initialization_script(oauth_popup_init_script())
        .on_navigation(move |url| {
            let href = url.as_str();
            if href.contains("hdm-oauth-done") {
                let src = source_nav.lock().ok().and_then(|g| g.clone());
                schedule_oauth_popup_close(
                    app_nav.clone(),
                    label_nav.clone(),
                    Arc::clone(&closing_nav),
                    0,
                    src,
                );
            }
            true
        })
        .on_page_load(move |window, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            let _ = window.eval(oauth_popup_init_script());
            let url = payload.url();
            let href = url.as_str();
            if href.contains("hdm-oauth-done") {
                let src = source_load.lock().ok().and_then(|g| g.clone());
                schedule_oauth_popup_close(
                    app_load.clone(),
                    label_load.clone(),
                    Arc::clone(&closing_load),
                    0,
                    src,
                );
                return;
            }
            if href.is_empty() || href == "about:blank" {
                return;
            }
            if is_oauth_provider_host(url) {
                seen_load.store(true, Ordering::SeqCst);
                return;
            }
            if has_oauth_callback_params(url) || seen_load.load(Ordering::SeqCst) {
                let src = source_load.lock().ok().and_then(|g| g.clone());
                schedule_oauth_popup_close(
                    app_load.clone(),
                    label_load.clone(),
                    Arc::clone(&closing_load),
                    1500,
                    src,
                );
            }
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        });

    if let Some(features) = apply_features {
        builder = builder.window_features(features);
    }
    if need_default_size {
        builder = builder.inner_size(480.0, 640.0).center();
    }

    builder.build().map_err(|e| e.to_string())
}

/// 是否应从业务页拦截并改为弹窗（已在提供商域内的后续跳转放行）。
fn should_intercept_fullpage_oauth(from_provider: bool, target: &tauri::Url) -> bool {
    if from_provider {
        return false;
    }
    is_oauth_login_url(target) || is_oauth_provider_host(target)
}

fn build_init_script(label: &str) -> String {
    let script = r#"
(function() {
  if (window.__HDM_EMBEDDED_INIT__) return;
  window.__HDM_EMBEDDED_INIT__ = true;
  var HDM_LABEL = '__HDM_LABEL_PLACEHOLDER__';

  function canEmit() {
    return !!(window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.emit);
  }

  /** @returns {boolean} 是否成功发出 */
  function emitEvent(name, payload) {
    try {
      if (!canEmit()) return false;
      window.__TAURI__.event.emit(name, payload);
      return true;
    } catch(e) {
      console.warn('[HDM] emit failed:', e);
      return false;
    }
  }

  function emitLocation() {
    var href = '';
    try { href = String(location.href || ''); } catch (e) { return; }
    if (!href) return;
    emitEvent('webview-url-changed', { label: HDM_LABEL, url: href });
  }

  try {
    var _pushState = history.pushState;
    var _replaceState = history.replaceState;
    history.pushState = function() {
      var ret = _pushState.apply(this, arguments);
      emitLocation();
      return ret;
    };
    history.replaceState = function() {
      var ret = _replaceState.apply(this, arguments);
      emitLocation();
      return ret;
    };
    window.addEventListener('popstate', emitLocation);
    window.addEventListener('hashchange', emitLocation);
  } catch (e) {}

  function isOauthLoginHref(href) {
    try {
      var u = new URL(href, location.href);
      var host = (u.hostname || '').toLowerCase();
      var path = (u.pathname || '').toLowerCase();
      var full = String(href).toLowerCase();
      if (host.indexOf('open.weixin.qq.com') >= 0) return true;
      if (host.indexOf('wx.qq.com') >= 0 &&
          (path.indexOf('connect') >= 0 || path.indexOf('oauth') >= 0 || path.indexOf('qrconnect') >= 0)) {
        return true;
      }
      if (host.indexOf('accounts.google.com') >= 0 ||
          host.indexOf('login.microsoftonline.com') >= 0 ||
          host.indexOf('login.live.com') >= 0 ||
          host.indexOf('appleid.apple.com') >= 0 ||
          host.indexOf('passport.alibaba.com') >= 0 ||
          host.indexOf('login.taobao.com') >= 0 ||
          host.indexOf('auth.alipay.com') >= 0 ||
          host.indexOf('passport.jd.com') >= 0 ||
          host.indexOf('graph.qq.com') >= 0 ||
          host.indexOf('open.douyin.com') >= 0 ||
          host.indexOf('passport.bilibili.com') >= 0) {
        return true;
      }
      // 通用 OAuth 授权端点：要求同时出现 response_type 与 client_id/appid
      if (full.indexOf('response_type=') >= 0 &&
          (full.indexOf('client_id=') >= 0 || full.indexOf('appid=') >= 0)) {
        return true;
      }
    } catch (err) {}
    return false;
  }

  function isNavigableBlankHref(href) {
    if (!href) return false;
    var s = String(href).trim().toLowerCase();
    if (!s || s === '#' || s.indexOf('javascript:') === 0 || s.indexOf('data:') === 0) return false;
    if (s === 'about:blank' || s.indexOf('about:blank#') === 0) return false;
    try {
      var u = new URL(href, location.href);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (err) {
      return false;
    }
  }

  document.addEventListener('click', function(e) {
    var el = e.target;
    while (el && el.tagName !== 'A') { el = el.parentElement; }
    if (!el || el.target !== '_blank' || !el.href) return;
    if (!isNavigableBlankHref(el.href)) return;
    e.preventDefault();
    e.stopPropagation();
    if (isOauthLoginHref(el.href)) {
      window.open(el.href, '_blank', 'width=480,height=640');
      return;
    }
    // 只走一条路：能 emit 就不要再 window.open（否则会再触发 on_new_window → 双开 Tab）
    if (!emitEvent('new-window-request', el.href)) {
      window.open(el.href, '_blank');
    }
  }, true);

  window.__HDM_TAB_MUTED__ = false;
  var lastAudioPayload = '';

  function isMediaPlaying(el) {
    return !el.paused && !el.ended && el.readyState > 0;
  }

  function scanAudioState() {
    var nodes = document.querySelectorAll('audio,video');
    var playing = false;
    for (var i = 0; i < nodes.length; i++) {
      if (isMediaPlaying(nodes[i])) { playing = true; break; }
    }
    var muted = !!window.__HDM_TAB_MUTED__;
    var key = (playing ? '1' : '0') + (muted ? '1' : '0');
    if (key === lastAudioPayload) return;
    lastAudioPayload = key;
    emitEvent('webview-audio-changed', { label: HDM_LABEL, playing: playing, muted: muted });
  }

  function forceMute(el) {
    if (!window.__HDM_TAB_MUTED__) return;
    if (!el.muted) { el.__hdmForcedMute = true; el.muted = true; }
  }

  function bindMedia(el) {
    if (!el || el.__hdmAudioBound) return;
    el.__hdmAudioBound = true;
    forceMute(el);
    ['play', 'pause', 'ended', 'volumechange', 'emptied'].forEach(function(ev) {
      el.addEventListener(ev, scanAudioState, true);
    });
  }

  function bindAllMedia(root) {
    try {
      var scope = root && root.querySelectorAll ? root : document;
      scope.querySelectorAll('audio,video').forEach(bindMedia);
    } catch (e) {}
  }

  window.__HDM_SET_MUTED__ = function(muted) {
    window.__HDM_TAB_MUTED__ = !!muted;
    document.querySelectorAll('audio,video').forEach(function(el) {
      if (muted) forceMute(el);
      else if (el.__hdmForcedMute) { el.muted = false; el.__hdmForcedMute = false; }
    });
    lastAudioPayload = '';
    scanAudioState();
  };

  var origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() {
    bindMedia(this);
    forceMute(this);
    var ret = origPlay.apply(this, arguments);
    try {
      if (ret && typeof ret.then === 'function') ret.then(scanAudioState, scanAudioState);
      else scanAudioState();
    } catch (e) { scanAudioState(); }
    return ret;
  };

  bindAllMedia(document);
  document.addEventListener('DOMContentLoaded', function() { bindAllMedia(document); });
  setInterval(scanAudioState, 1000);
})();
"#;
    let core = script.replace("__HDM_LABEL_PLACEHOLDER__", label);
    // 页内嗅探浮层：release 编译进二进制；debug 在 on_page_load 从磁盘热加载（见 inject_sniff_overlay_dev）。
    #[cfg(not(debug_assertions))]
    {
        let overlay = include_str!("../../generated/sniff-overlay.js");
        return format!(
            "{core}\n{overlay}\ntry{{window.__HDM_MOUNT_SNIFF_OVERLAY__&&window.__HDM_MOUNT_SNIFF_OVERLAY__({label:?})}}catch(e){{console.warn('[HDM] sniff mount',e)}}"
        );
    }
    #[cfg(debug_assertions)]
    {
        let _ = label;
        core
    }
}

/// debug：每次页面加载结束时从 `generated/sniff-overlay.js` 再注入，刷新即可拿到最新 build:inject 产物。
#[cfg(debug_assertions)]
fn inject_sniff_overlay_dev(webview: &Webview, label: &str) {
    let path =
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("generated/sniff-overlay.js");
    match std::fs::read_to_string(&path) {
        Ok(overlay) => {
            let script = format!(
                "{overlay}\ntry{{var __hdmHost=document.querySelector('[data-hdm-sniff-overlay]');if(__hdmHost)__hdmHost.remove();window.__HDM_SNIFF_OVERLAY_MOUNTED__=false;window.__HDM_MOUNT_SNIFF_OVERLAY__&&window.__HDM_MOUNT_SNIFF_OVERLAY__({label:?})}}catch(e){{console.warn('[HDM] sniff mount',e)}}"
            );
            if let Err(err) = webview.eval(&script) {
                eprintln!("[HDM] sniff overlay eval failed: {err}");
            }
        }
        Err(err) => {
            eprintln!(
                "[HDM] sniff overlay missing at {}: {err} (pnpm --filter web build:inject)",
                path.display()
            );
        }
    }
}

#[cfg(not(debug_assertions))]
fn inject_sniff_overlay_dev(_webview: &Webview, _label: &str) {}

#[tauri::command]
pub async fn eval_in_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    script: String,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    webview.eval(&script).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_embedded_webview_muted(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    muted: bool,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    let script = format!(
        "try{{window.__HDM_SET_MUTED__&&window.__HDM_SET_MUTED__({})}}catch(e){{}}",
        if muted { "true" } else { "false" }
    );
    webview.eval(&script).map_err(|e| e.to_string())
}

/// 设置嵌入页缩放（1.0 = 100%），限制在 0.5x–3x。
#[tauri::command]
pub async fn set_embedded_webview_zoom(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    zoom: f64,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    if !zoom.is_finite() {
        return Err("invalid zoom factor".to_string());
    }
    let clamped = zoom.clamp(0.5, 3.0);
    webview.set_zoom(clamped).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_embedded_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let parsed_url: tauri::Url = url.parse().map_err(|e: url::ParseError| e.to_string())?;
    if !is_http_url(&parsed_url) {
        return Err(format!("unsupported url scheme: {}", parsed_url.scheme()));
    }

    // 已存在：只同步尺寸（切模块回来的 reattach）。不要 navigate，否则页面会重载。
    // 地址栏跳转请走 navigate_embedded_webview。
    if let Some(existing) = app.get_webview(&label) {
        let _ = parsed_url; // 保留解析校验；故意不导航
        existing
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        existing
            .set_size(tauri::LogicalSize::new(width.max(1.0), height.max(1.0)))
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    if width < 1.0 || height < 1.0 {
        return Err(format!(
            "invalid webview size: {width}x{height} (layout not ready)"
        ));
    }

    let label_for_nav = label.clone();
    let app_for_nav = app.clone();
    let label_for_title = label.clone();
    let app_for_title = app.clone();
    let app_for_new = app.clone();
    let label_for_load = label.clone();
    let app_for_load = app.clone();

    // 整页 OAuth 拦截状态：是否已在提供商域；短时防抖避免连开多个弹窗
    let on_provider = Arc::new(AtomicBool::new(
        is_oauth_provider_host(&parsed_url) || is_oauth_login_url(&parsed_url),
    ));
    let intercept_guard = Arc::new(AtomicBool::new(false));
    let source_label_for_oauth = label.clone();

    let builder =
        tauri::webview::WebviewBuilder::new(&label, tauri::WebviewUrl::External(parsed_url))
            .disable_drag_drop_handler()
            .initialization_script(build_init_script(&label_for_nav))
            .on_navigation({
                let on_provider = Arc::clone(&on_provider);
                let intercept_guard = Arc::clone(&intercept_guard);
                let app_for_oauth = app.clone();
                let source_label = source_label_for_oauth.clone();
                move |nav_url| {
                    let from_provider = on_provider.load(Ordering::SeqCst);
                    if should_intercept_fullpage_oauth(from_provider, &nav_url) {
                        let href = nav_url.to_string();
                        // 防抖：正在开弹窗时忽略重复 navigation
                        if intercept_guard
                            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                            .is_ok()
                        {
                            let app = app_for_oauth.clone();
                            let source = source_label.clone();
                            let guard = Arc::clone(&intercept_guard);
                            match create_oauth_popup_from_url(&app, &href, Some(source)) {
                                Ok(_) => {
                                    eprintln!("[HDM] full-page OAuth intercepted → popup: {href}");
                                }
                                Err(err) => {
                                    eprintln!("[HDM] full-page OAuth popup failed: {err}");
                                    // 弹窗失败则放行整页，避免用户完全无法登录
                                    intercept_guard.store(false, Ordering::SeqCst);
                                    on_provider.store(
                                        is_oauth_provider_host(&nav_url)
                                            || is_oauth_login_url(&nav_url),
                                        Ordering::SeqCst,
                                    );
                                    let payload = serde_json::json!({
                                        "label": label_for_nav.clone(),
                                        "url": href,
                                    });
                                    let _ = app_for_nav.emit("webview-url-changed", &payload);
                                    return true;
                                }
                            }
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(2500)).await;
                                guard.store(false, Ordering::SeqCst);
                            });
                        }
                        // 拦下整页导航，业务页保持原 URL
                        return false;
                    }

                    on_provider.store(
                        is_oauth_provider_host(&nav_url) || is_oauth_login_url(&nav_url),
                        Ordering::SeqCst,
                    );
                    let payload = serde_json::json!({
                        "label": label_for_nav.clone(),
                        "url": nav_url.to_string(),
                    });
                    let _ = app_for_nav.emit("webview-url-changed", &payload);
                    true
                }
            })
            .on_page_load(move |webview, payload| {
                let loading = match payload.event() {
                    PageLoadEvent::Started => true,
                    PageLoadEvent::Finished => false,
                };
                let _ = app_for_load.emit(
                    "webview-loading",
                    serde_json::json!({
                        "label": label_for_load.clone(),
                        "loading": loading,
                    }),
                );
                if !loading {
                    inject_sniff_overlay_dev(&webview, &label_for_load);
                }
            })
            .on_document_title_changed(move |_webview, title| {
                let payload = serde_json::json!({
                    "label": label_for_title.clone(),
                    "title": title,
                });
                let _ = app_for_title.emit("webview-title-changed", &payload);
            })
            .on_new_window(move |new_url, features| {
                if should_open_as_popup(&new_url, &features) {
                    match create_oauth_popup(&app_for_new, features) {
                        Ok(window) => NewWindowResponse::Create { window },
                        Err(err) => {
                            eprintln!("[HDM] oauth popup failed: {err}");
                            NewWindowResponse::Deny
                        }
                    }
                } else {
                    let href = new_url.as_str();
                    if is_http_url(&new_url) && !href.is_empty() {
                        let _ = app_for_new.emit("new-window-request", href);
                    }
                    NewWindowResponse::Deny
                }
            });

    window
        .add_child(
            builder,
            tauri::LogicalPosition::new(x, y),
            tauri::LogicalSize::new(width, height),
        )
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn navigate_embedded_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    url: String,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    let parsed_url: tauri::Url = url.parse().map_err(|e: url::ParseError| e.to_string())?;
    if !is_http_url(&parsed_url) {
        return Err(format!("unsupported url scheme: {}", parsed_url.scheme()));
    }
    webview.navigate(parsed_url).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn resize_embedded_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    webview
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    webview
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn show_embedded_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    webview.show().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn hide_embedded_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    webview.hide().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_embedded_webview(
    caller: tauri::Webview,
    app: AppHandle,
    label: String,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("webview not found: {label}"))?;
    webview.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn emit_new_window(
    caller: tauri::Webview,
    app: AppHandle,
    url: String,
) -> Result<(), String> {
    crate::commands::ensure_main_caller(&caller)?;
    app.emit("new-window-request", &url)
        .map_err(|e| e.to_string())
}
