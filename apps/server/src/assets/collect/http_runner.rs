//! 小文件 / 无 aria2 时的 HTTP 直链下载（reqwest）。

use std::{path::PathBuf, sync::Arc, time::Duration};

use download::BROWSER_USER_AGENT;
use tokio::sync::OwnedSemaphorePermit;

use super::{task, CollectService};

const MAX_HTTP_BYTES: u64 = 100 * 1024 * 1024;

pub async fn run(svc: &Arc<CollectService>, row: task::TaskRow, permit: OwnedSemaphorePermit) {
    execute(svc, &row).await;
    svc.drop_control(&row.id);
    drop(permit);
    svc.pump();
}

async fn execute(svc: &Arc<CollectService>, row: &task::TaskRow) {
    let Ok(lib) = svc.resolve_library(&row.library_id).await else {
        svc.fail(&row.id, "目标库不存在或未打开").await;
        return;
    };
    let task_dir = svc.aria2_task_dir_for(&lib, &row.id);
    if let Err(error) = tokio::fs::create_dir_all(&task_dir).await {
        svc.fail(&row.id, &format!("创建下载目录失败: {error}")).await;
        return;
    }

    let out_name = task::output_name(&row);
    // 防盗链头随任务落库：重启 / 重试后仍能带上，不再依赖进程内 map。
    let referer = row.referer.clone();
    let user_agent = row.user_agent.clone();
    let cookie = row.cookie.clone();
    svc.set_state(&row.id, task::STATE_DOWNLOADING).await;

    match fetch_to_file(
        &row.url,
        referer.as_deref(),
        user_agent.as_deref(),
        cookie.as_deref(),
        &task_dir.join(&out_name),
    )
    .await
    {
        Ok(path) => {
            svc.flush().await;
            svc.ingest(&row.id, &path.to_string_lossy()).await;
        }
        Err(message) => {
            svc.fail(&row.id, &message).await;
        }
    }
}

async fn fetch_to_file(
    url: &str,
    referer: Option<&str>,
    user_agent: Option<&str>,
    cookie: Option<&str>,
    dest: &std::path::Path,
) -> Result<PathBuf, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        // 逐跳校验 Location，避免公网地址跳到内网绕过 SSRF 防护。
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("构造 HTTP 客户端失败: {e}"))?;
    let agent = user_agent
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(BROWSER_USER_AGENT);

    let mut current = url.to_string();
    let mut redirects = 0usize;
    let response = loop {
        let parsed = crate::assets::import::ensure_public_url(&current)
            .await
            .map_err(|error| format!("地址校验失败: {error}"))?;
        current = parsed.to_string();

        let mut request = client
            .get(&current)
            .header(reqwest::header::USER_AGENT, agent);
        if let Some(cookie) = cookie.filter(|value| !value.trim().is_empty()) {
            request = request.header(reqwest::header::COOKIE, cookie.trim());
        }
        if let Some(referer) = referer.filter(|r| !r.trim().is_empty()) {
            request = request.header(reqwest::header::REFERER, referer);
        } else if current.to_ascii_lowercase().contains("bilivideo")
            || current.to_ascii_lowercase().contains("bilibili.com")
        {
            request = request.header(reqwest::header::REFERER, "https://www.bilibili.com/");
        }

        let response = request
            .send()
            .await
            .map_err(|e| format!("请求失败: {e}"))?;
        if response.status().is_redirection() {
            if redirects >= 5 {
                return Err("重定向次数过多".to_string());
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| "重定向地址缺失".to_string())?;
            current = parsed
                .join(location)
                .map_err(|_| "重定向地址无效".to_string())?
                .to_string();
            redirects += 1;
            continue;
        }
        break response;
    };
    if !response.status().is_success() {
        return Err(format!("上游返回 {}", response.status().as_u16()));
    }
    if let Some(len) = response.content_length() {
        if len > MAX_HTTP_BYTES {
            return Err("文件超过 100MB，请改用 aria2 或检查链接".to_string());
        }
    }

    let mut body = Vec::new();
    let mut response = response;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?
    {
        if body.len() as u64 + chunk.len() as u64 > MAX_HTTP_BYTES {
            return Err("文件超过 100MB，请改用 aria2 或检查链接".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    if body.is_empty() {
        return Err("响应体为空".to_string());
    }

    let tmp = dest.with_extension(format!(
        "{}.part",
        dest.extension().and_then(|e| e.to_str()).unwrap_or("bin")
    ));
    tokio::fs::write(&tmp, &body)
        .await
        .map_err(|e| format!("写入失败: {e}"))?;
    tokio::fs::rename(&tmp, dest)
        .await
        .map_err(|e| format!("落盘失败: {e}"))?;
    Ok(dest.to_path_buf())
}
