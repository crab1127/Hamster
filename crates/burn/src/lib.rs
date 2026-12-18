//! 在 QuickJS 里运行 burn 爬虫脚本，并把宿主能力交给外部注入。
//!
//! 架构（对标 hdm-extract / 极简 runtime）：
//! - `script/runtime.js`：bundle 出的核心（Burn 基类 + 依赖 + quickjs-host 单桥宿主），
//!   eval 后暴露全局 `Burn` / `__BURN_DEFAULT_HOST__` / `__BURN_CREATE__` / `__BURN_CALL__`。
//! - `script/<key>.js`：每个站点一个独立脚本（平铺），是去掉 TS 类型后的纯
//!   `class Brun extends Burn {...}`，语义可读；首行 `// @burn-site <category>/<key>`
//!   携带分类元数据，运行时扫描 script/ 目录加载（不生成 Rust 清单文件）。
//! - 本 crate：注入 `__host_call` 单桥与 `console` → eval runtime → 扫描并 eval 所有站点脚本
//!   （把 `class Brun` 重命名为唯一类名）→ 调用时拼表达式 `__BURN_CALL__(() => ...)`。
//! - 真正的网络 / 浏览器 / cookie 能力由 `BurnHost` trait 的实现者（desktop）提供。
//!
//! 线协议见 `packages/burn/src/quickjs-host.ts` 顶部注释。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use rquickjs::{
    function::Async, prelude::Func, AsyncContext, AsyncRuntime, Ctx, Error as JsError, Function,
    Object, Promise, Result as JsResult,
};
use serde_json::Value;

/// 把宿主错误转成 JS Promise rejection（不需要 Ctx，避开 async 闭包生命周期限制）。
fn host_error(msg: String) -> JsError {
    JsError::new_into_js_message("BurnHost", "String", msg)
}

/// 核心 runtime（Burn 基类 + 单桥宿主 + 调用入口）。
pub const BURN_RUNTIME_SCRIPT: &str = include_str!("../script/runtime.js");

/// 站点脚本元数据（由脚本首行 `// @burn-site <category>/<key>` 解析而来）。
#[derive(Debug, Clone)]
struct SiteScript {
    category: String,
    key: String,
    source: String,
}

/// 站点脚本目录：优先环境变量，其次 crate 源码目录下的 script/（开发/测试），
/// 最后可执行文件同级的 script/（打包后由部署方放置）。
fn default_script_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("HDM_BURN_SCRIPT_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("script");
    if manifest_dir.exists() {
        return manifest_dir;
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("script")))
        .unwrap_or(manifest_dir)
}

/// 解析站点脚本首行的分类元数据。
fn parse_site_header(source: &str) -> Option<(String, String)> {
    let first = source.lines().next()?.trim();
    let meta = first.strip_prefix("// @burn-site ")?.trim();
    let (category, key) = meta.split_once('/')?;
    let category = category.trim();
    let key = key.trim();
    if category.is_empty() || key.is_empty() {
        return None;
    }
    Some((category.to_string(), key.to_string()))
}

/// 扫描目录中的站点脚本（排除 runtime.js），按 (category, key) 排序并校验 key 唯一。
fn load_site_scripts(dir: &Path) -> Result<Vec<SiteScript>, String> {
    let entries = fs::read_dir(dir)
        .map_err(|e| format!("读取站点脚本目录 {} 失败: {e}", dir.display()))?;
    let mut sites = Vec::new();
    for entry in entries {
        let path = entry
            .map_err(|e| format!("遍历站点脚本目录 {} 失败: {e}", dir.display()))?
            .path();
        if path.extension().and_then(|e| e.to_str()) != Some("js") {
            continue;
        }
        if path.file_name().and_then(|n| n.to_str()) == Some("runtime.js") {
            continue;
        }
        let source = fs::read_to_string(&path)
            .map_err(|e| format!("读取站点脚本 {} 失败: {e}", path.display()))?;
        let (category, key) = parse_site_header(&source).ok_or_else(|| {
            format!(
                "站点脚本 {} 缺少首行元数据 `// @burn-site <category>/<key>`",
                path.display()
            )
        })?;
        sites.push(SiteScript {
            category,
            key,
            source,
        });
    }
    sites.sort_by(|a, b| (&a.category, &a.key).cmp(&(&b.category, &b.key)));
    for pair in sites.windows(2) {
        if pair[0].key.eq_ignore_ascii_case(&pair[1].key) {
            return Err(format!("重复的站点 key: {}", pair[0].key));
        }
    }
    Ok(sites)
}

/* =========================================================================
 * 宿主能力：由 desktop 实现并注入
 * ========================================================================= */

/// 宿主侧能力集合。所有数据都以 JSON 字符串跨界，避免维护两套 struct。
#[async_trait]
pub trait BurnHost: Send + Sync + 'static {
    /// 入参 reqJson，返回 respJson（status/headers/body(base64)/url）。
    async fn request(&self, req_json: String) -> Result<String, String>;

    /// 真浏览器拉取：入参 (url, optsJson)，返回 {html,url?,cookies?} JSON。
    async fn webget(&self, url: String, opts_json: String) -> Result<String, String>;

    /// cookie 变化通知（基类 updateCookieFromResponse / webget 回传时触发）。
    fn set_cookie(&self, cookie: String);

    /// CSPRNG：返回 length 个 0..=255 的字节。
    fn random_bytes(&self, length: usize) -> Vec<u8>;

    /// 日志：level ∈ log/debug/info/warn/error。
    fn log(&self, level: &str, message: String);
}

/* =========================================================================
 * 单桥分发
 * ========================================================================= */

/// `__host_call(type, payloadJson)` 的 Rust 侧实现：按 type 分发到 BurnHost 能力。
async fn dispatch_host(
    host: &dyn BurnHost,
    kind: String,
    payload: String,
) -> Result<String, String> {
    match kind.as_str() {
        "request" => host.request(payload).await,
        "webget" => {
            let v: Value = serde_json::from_str(&payload)
                .map_err(|e| format!("bad webget payload json: {e}"))?;
            let url = v["url"]
                .as_str()
                .ok_or_else(|| "webget payload missing url".to_string())?
                .to_string();
            let opts = v
                .get("options")
                .map(|o| o.to_string())
                .unwrap_or_else(|| "{}".to_string());
            host.webget(url, opts).await
        }
        "set_cookie" => {
            let v: Value = serde_json::from_str(&payload)
                .map_err(|e| format!("bad set_cookie payload json: {e}"))?;
            host.set_cookie(v["cookie"].as_str().unwrap_or("").to_string());
            Ok("{}".to_string())
        }
        other => Err(format!("unknown host call: {other}")),
    }
}

/* =========================================================================
 * 站点元数据（由运行时扫描 script/ 目录得到的站点列表算出）
 * ========================================================================= */

/// 站点 key → 唯一 JS 类名（与站点脚本里的 `class Brun` 重命名保持一致）。
fn class_name_for(key: &str) -> String {
    let safe: String = key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!("Burn_{safe}")
}

/// 把 JSON 值编码成可嵌入 JS 表达式的字面量。
fn json_arg(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".to_string())
}

/* =========================================================================
 * Runner
 * ========================================================================= */

/// 一个 QuickJS 运行时实例。持有 AsyncRuntime/AsyncContext 与已加载站点列表。
pub struct Runner {
    rt: AsyncRuntime,
    ctx: AsyncContext,
    sites: Vec<SiteScript>,
}

impl Runner {
    /// 使用默认站点目录（见 [`default_script_dir`]）新建运行时。
    pub async fn new(host: Arc<dyn BurnHost>) -> Result<Self, String> {
        Self::with_script_dir(host, default_script_dir()).await
    }

    /// 从指定目录加载站点脚本，注入全局桥接并初始化 QuickJS（runtime + 所有站点）。
    pub async fn with_script_dir(
        host: Arc<dyn BurnHost>,
        script_dir: impl AsRef<Path>,
    ) -> Result<Self, String> {
        let sites = load_site_scripts(script_dir.as_ref())?;

        let rt = AsyncRuntime::new().map_err(|e| format!("创建 QuickJS runtime 失败: {e}"))?;
        let ctx = AsyncContext::full(&rt)
            .await
            .map_err(|e| format!("创建 QuickJS context 失败: {e}"))?;

        let site_sources: Vec<(String, String)> = sites
            .iter()
            .map(|s| (s.key.clone(), s.source.clone()))
            .collect();

        let init = ctx
            .async_with(async move |ctx: Ctx<'_>| -> Result<(), String> {
                install_globals(&ctx, Arc::clone(&host)).map_err(|e| format!("{e}"))?;
                // 1) 先加载核心 runtime（安装 Burn 基类 / 默认宿主 / 调用入口）。
                ctx.eval::<(), _>(BURN_RUNTIME_SCRIPT)
                    .map_err(|e| format!("加载 runtime.js 失败: {e}"))?;
                // 2) 再依次加载站点脚本：去类型后的纯 `class Brun extends Burn {...}`，
                //    把类名替换成唯一名后 eval，调用时直接 `__BURN_CREATE__(Burn_<key>)`。
                for (key, script) in site_sources {
                    let class_name = class_name_for(&key);
                    let renamed =
                        script.replacen("class Brun ", &format!("class {class_name} "), 1);
                    ctx.eval::<(), _>(renamed.as_str())
                        .map_err(|e| format!("加载站点脚本 {key} 失败: {e}"))?;
                }
                Ok(())
            })
            .await
            .map_err(|e| format!("初始化 burn 失败: {e}"))?;
        init?;

        Ok(Self { rt, ctx, sites })
    }

    /// 按 key（大小写不敏感）查找站点，返回规范 key。
    fn resolve_site_key(&self, input: &str) -> Option<&str> {
        self.sites
            .iter()
            .find(|s| s.key.eq_ignore_ascii_case(input))
            .map(|s| s.key.as_str())
    }

    fn sites_json(&self, args_json: &str) -> Result<String, String> {
        let args: Vec<Value> = if args_json.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(args_json).map_err(|e| format!("bad args json: {e}"))?
        };
        let category = args
            .first()
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty());
        let keys: Vec<&str> = self
            .sites
            .iter()
            .filter(|s| category.is_none_or(|c| c == s.category))
            .map(|s| s.key.as_str())
            .collect();
        serde_json::to_string(&keys).map_err(|e| e.to_string())
    }

    fn categories_json(&self) -> String {
        let mut cats: Vec<&str> = Vec::new();
        for s in &self.sites {
            if !cats.contains(&s.category.as_str()) {
                cats.push(s.category.as_str());
            }
        }
        serde_json::to_string(&cats).unwrap_or_else(|_| "[]".to_string())
    }

    /// 统一入口：`sites` / `categories` 由 Rust 本地计算，其余拼表达式调用站点实例。
    pub async fn invoke(&self, method: &str, args_json: &str) -> Result<String, String> {
        match method {
            "sites" => return self.sites_json(args_json),
            "categories" => return Ok(self.categories_json()),
            "latest" | "search" | "extract" => {}
            other => return Err(format!("unknown burn method: {other}")),
        }

        let args: Vec<Value> =
            serde_json::from_str(args_json).map_err(|e| format!("bad args json: {e}"))?;
        let site = args.first().and_then(|v| v.as_str()).unwrap_or("");
        let key = self
            .resolve_site_key(site)
            .ok_or_else(|| format!("unknown burn site: {site}"))?;
        let ctor = class_name_for(key);

        // 构造调用表达式（参数以 JSON 字面量注入；page 缺省/null 时回退 1）。
        let call = match method {
            "latest" => {
                let page = match args.get(1) {
                    Some(v) if !v.is_null() => json_arg(v),
                    _ => "1".to_string(),
                };
                format!("__BURN_CREATE__({ctor}).latest({page})")
            }
            "search" => {
                let kw = args
                    .get(1)
                    .map(json_arg)
                    .unwrap_or_else(|| "undefined".to_string());
                let page = match args.get(2) {
                    Some(v) if !v.is_null() => json_arg(v),
                    _ => "1".to_string(),
                };
                format!("__BURN_CREATE__({ctor}).search({kw}, {page})")
            }
            "extract" => {
                let url = args
                    .get(1)
                    .map(json_arg)
                    .unwrap_or_else(|| "undefined".to_string());
                format!("__BURN_CREATE__({ctor}).extract({url})")
            }
            _ => unreachable!(),
        };
        let expr = format!("__BURN_CALL__(() => {call})");

        let out = self
            .ctx
            .async_with(async move |ctx: Ctx<'_>| -> Result<String, String> {
                let promised: Promise = ctx
                    .eval(expr.as_str())
                    .map_err(|e| format!("调用 burn.{method} 失败: {e}"))?;
                promised
                    .into_future::<String>()
                    .await
                    .map_err(|e| format!("burn 脚本异常: {e}"))
            })
            .await
            .map_err(|e| format!("驱动 burn.{method} 失败: {e}"))?;
        out
    }

    /// drain 完剩余 job（invoke 之后一般无需手动调用）。
    pub async fn idle(&self) -> Result<(), String> {
        self.rt
            .idle()
            .await
            .map_err(|e| format!("drain QuickJS jobs 失败: {e}"))
    }
}

/* =========================================================================
 * 全局注入
 * ========================================================================= */

fn install_globals(ctx: &Ctx<'_>, host: Arc<dyn BurnHost>) -> JsResult<()> {
    let global = ctx.globals();

    // burn runtime 探测依赖这些标记之一。
    global.set("__QUICKJS__", true)?;
    global.set("quickjs", true)?;

    // console：quickjs-host 的 logger 与告警走这里。
    let console = Object::new(ctx.clone())?;
    for level in ["log", "debug", "info", "warn", "error"] {
        let h = Arc::clone(&host);
        let name = level.to_string();
        console.set(
            level,
            Func::from(move |msg: String| h.log(&name, msg)),
        )?;
    }
    global.set("console", console)?;

    // __host_call(type, payloadJson) -> Promise<string>：唯一异步宿主桥。
    {
        let h = Arc::clone(&host);
        let f = Function::new(
            ctx.clone(),
            Async(move |kind: String, payload: String| {
                let h = Arc::clone(&h);
                async move { dispatch_host(h.as_ref(), kind, payload).await.map_err(host_error) }
            }),
        )?;
        global.set("__host_call", f.with_name("__host_call")?)?;
    }

    // __host_random_bytes(n) -> number[]：randomBytes 需要同步 API，单独注入。
    {
        let h = Arc::clone(&host);
        global.set(
            "__host_random_bytes",
            Func::from(move |n: usize| h.random_bytes(n)),
        )?;
    }

    Ok(())
}
