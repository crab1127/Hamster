//! 用模拟宿主验证：bundle 能被 QuickJS 加载，__host_* 桥接可用，invoke 返回 JSON。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use hdm_burn::{BurnHost, Runner};
use serde_json::json;

#[derive(Default)]
struct MockHost {
    request_calls: AtomicUsize,
    cookies: Mutex<Vec<String>>,
    logs: Mutex<Vec<String>>,
}

#[async_trait]
impl BurnHost for MockHost {
    async fn request(&self, req_json: String) -> Result<String, String> {
        self.request_calls.fetch_add(1, Ordering::SeqCst);
        let req: serde_json::Value = serde_json::from_str(&req_json).map_err(|e| e.to_string())?;
        let url = req["url"].as_str().unwrap_or("");
        // body 是 base64("{}")，content-type 声明 json → 基类解析成对象。
        Ok(json!({
            "status": 200,
            "headers": {"content-type": "application/json"},
            "body": "e30=",
            "url": url,
        })
        .to_string())
    }

    async fn webget(&self, url: String, _opts_json: String) -> Result<String, String> {
        Ok(json!({ "html": "<html></html>", "url": url, "cookies": "buvid3=test" }).to_string())
    }

    fn set_cookie(&self, cookie: String) {
        self.cookies.lock().unwrap().push(cookie);
    }

    fn random_bytes(&self, length: usize) -> Vec<u8> {
        (0..length).map(|i| (i % 256) as u8).collect()
    }

    fn log(&self, _level: &str, message: String) {
        self.logs.lock().unwrap().push(message);
    }
}

#[tokio::test]
async fn loads_bundle_and_lists_sites() {
    let host = Arc::new(MockHost::default());
    let runner = Runner::new(host.clone()).await.expect("runner init");

    let out = runner.invoke("sites", "[]").await.expect("invoke sites");
    let sites: Vec<String> = serde_json::from_str(&out).expect("sites json");
    assert!(sites.contains(&"bilibili".to_string()), "sites={sites:?}");
}

#[tokio::test]
async fn sites_are_grouped_by_category() {
    let host = Arc::new(MockHost::default());
    let runner = Runner::new(host).await.expect("runner init");

    let out = runner.invoke("categories", "[]").await.expect("invoke categories");
    let categories: Vec<String> = serde_json::from_str(&out).expect("categories json");
    assert!(categories.contains(&"video".to_string()), "categories={categories:?}");

    let out = runner.invoke("sites", r#"["video"]"#).await.expect("invoke sites by category");
    let sites: Vec<String> = serde_json::from_str(&out).expect("sites json");
    assert!(sites.contains(&"bilibili".to_string()), "video sites={sites:?}");

    // comic/music 目前还没有站点脚本，按分类过滤应返回空数组而不是报错。
    for category in ["comic", "music"] {
        let args = format!(r#"["{category}"]"#);
        let out = runner.invoke("sites", &args).await.unwrap_or_else(|e| panic!("sites {category}: {e}"));
        let sites: Vec<String> = serde_json::from_str(&out).expect("sites json");
        assert!(sites.is_empty(), "{category} sites should be empty, got {sites:?}");
    }
}

#[tokio::test]
async fn request_bridge_is_used() {
    let host = Arc::new(MockHost::default());
    let runner = Runner::new(host.clone()).await.expect("runner init");

    // bilibili.latest 会走 host.request → 模拟响应 code 非 0 → 返回 null，
    // 但关键是 __host_request 桥接被调用（计数 > 0）。
    let out = runner.invoke("latest", r#"["bilibili",1]"#).await.expect("invoke latest");
    assert_eq!(out, "null", "mock 响应应让 latest 返回 null, got {out}");
    assert!(
        host.request_calls.load(std::sync::atomic::Ordering::SeqCst) > 0,
        "__host_request 应被调用"
    );
}
