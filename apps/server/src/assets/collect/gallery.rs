//! gallery-dl 解析与下载（图集 / 漫画页）。
//!
//! 解析用 `-j/--dump-json`（不下文件）；下载整集用默认命名落到任务目录，再逐文件入库。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use hdm_api_contract::{GalleryDlContent, GalleryItemDTO};
use model_runtime::{ProgressLine, ToolId};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::OwnedSemaphorePermit,
};

use super::{task, CollectService};

const PROBE_TIMEOUT: Duration = Duration::from_secs(45);
const PROGRESS_TICK: Duration = Duration::from_millis(800);
/// 解析预览最多回多少条，避免巨型图集把 UI 打爆。
const PROBE_ITEM_LIMIT: usize = 80;

#[derive(Debug, Clone)]
pub struct GalleryItem {
    pub url: String,
    pub filename: Option<String>,
    pub extension: Option<String>,
}

/// `gallery-dl -j`：不下文件，只吐 NDJSON。
pub async fn probe(exe: &Path, url: &str) -> Result<GalleryDlContent, String> {
    let mut command = tokio::process::Command::new(exe);
    command
        .args(["-j", "--range", &format!("1-{PROBE_ITEM_LIMIT}"), url])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }

    let output = match tokio::time::timeout(PROBE_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(format!("启动 gallery-dl 失败: {error}")),
        Err(_) => return Err("图集解析超时（45 秒）".to_string()),
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let items = parse_dump_json(&stdout);
    if items.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let hint = stderr
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("这个地址 gallery-dl 解析不出图集");
        return Err(hint.to_string());
    }

    Ok(to_probe_content(url, &items))
}

pub fn parse_dump_json(text: &str) -> Vec<GalleryItem> {
    let mut items = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        // gallery-dl 有时先打一条元数据对象（没有 url）。
        let Some(url) = value
            .get("url")
            .or_else(|| value.get("file_url"))
            .and_then(|v| v.as_str())
            .map(str::to_string)
        else {
            continue;
        };
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            continue;
        }
        let filename = value
            .get("filename")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let extension = value
            .get("extension")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        items.push(GalleryItem {
            url,
            filename,
            extension,
        });
        if items.len() >= PROBE_ITEM_LIMIT {
            break;
        }
    }
    items
}

pub fn to_probe_content(page_url: &str, items: &[GalleryItem]) -> GalleryDlContent {
    let title = page_url
        .split(['?', '#'])
        .next()
        .and_then(|path| path.trim_end_matches('/').rsplit('/').next())
        .filter(|segment| !segment.is_empty())
        .unwrap_or("图集");

    let entries = items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let file_name = item
                .filename
                .clone()
                .or_else(|| {
                    item.extension
                        .as_ref()
                        .map(|ext| format!("image-{}.{ext}", index + 1))
                })
                .unwrap_or_else(|| format!("image-{}", index + 1));
            GalleryItemDTO {
                index: index as u32 + 1,
                url: item.url.clone(),
                file_name,
                extension: item.extension.clone(),
            }
        })
        .collect();

    GalleryDlContent {
        url: page_url.to_string(),
        title: title.to_string(),
        entry_count: items.len() as u32,
        items: entries,
    }
}

/// 整集下载 runner。
pub async fn run(svc: &Arc<CollectService>, row: task::TaskRow, permit: OwnedSemaphorePermit) {
    execute(svc, &row).await;
    svc.drop_control(&row.id);
    drop(permit);
    svc.pump();
}

async fn execute(svc: &Arc<CollectService>, row: &task::TaskRow) {
    let Some(exe) = svc.tools().executable(ToolId::GalleryDl) else {
        svc.fail(
            &row.id,
            "还缺 gallery-dl：去 设置 → 外部工具 点「下载」。",
        )
        .await;
        return;
    };

    let task_dir = svc.aria2_task_dir(&row.id);
    if let Err(error) = tokio::fs::create_dir_all(&task_dir).await {
        svc.fail(&row.id, &format!("创建下载目录失败: {error}")).await;
        return;
    }

    let expected = row
        .format_id
        .as_deref()
        .and_then(|raw| raw.strip_prefix("count:"))
        .and_then(|raw| raw.parse::<u64>().ok());

    let control = svc.control_for(&row.id);
    svc.seed_live(&row.id, &row.library_id, row.progress as f32);

    let dir_arg = strip_unc_prefix(&task_dir);
    let mut args = vec![
        "--directory".to_string(),
        dir_arg.to_string_lossy().to_string(),
        "--filename".to_string(),
        "{num:>03}.{extension}".to_string(),
    ];
    // 原站请求头随任务落库：防盗链 / UA 走 `-o headers.*`；
    // Cookie 单独走按域限定的临时文件（`--cookies`），不进命令行、不带给第三方 CDN。
    for (name, value) in [
        ("Referer", row.referer.as_deref()),
        ("User-Agent", row.user_agent.as_deref()),
    ] {
        let Some(trimmed) = value.map(str::trim).filter(|value| !value.is_empty()) else {
            continue;
        };
        if trimmed.contains('\r') || trimmed.contains('\n') {
            continue;
        }
        args.push("-o".to_string());
        args.push(format!("headers.{name}={trimmed}"));
    }
    let cookie_file = download::TempCookieFile::create(&row.url, row.cookie.as_deref());
    if let Some(path) = cookie_file.path() {
        args.push("--cookies".to_string());
        args.push(path.to_string_lossy().to_string());
    }
    args.push(row.url.clone());

    tracing::debug!(
        task_id = %row.id,
        exe = %exe.display(),
        args = ?args,
        "启动 gallery-dl"
    );

    let mut command = tokio::process::Command::new(&exe);
    command
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            svc.fail(&row.id, &format!("启动 gallery-dl 失败: {error}"))
                .await;
            return;
        }
    };
    if let Some(pid) = child.id() {
        control.set_pid(pid);
    }
    svc.set_state(&row.id, task::STATE_DOWNLOADING).await;

    let stderr = child.stderr.take();
    let stderr_handle = tokio::spawn(async move {
        let mut tail = None;
        if let Some(stderr) = stderr {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    tail = Some(line.trim().to_string());
                }
            }
        }
        tail
    });

    let status = {
        let mut ticker = tokio::time::interval(PROGRESS_TICK);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                status = child.wait() => break status,
                _ = ticker.tick() => {
                    let done = count_files(&task_dir).await;
                    if done > 0 {
                        let total = expected.unwrap_or(done).max(done);
                        svc.on_progress(
                            &row.id,
                            &ProgressLine {
                                status: "downloading".into(),
                                file: Some("gallery".into()),
                                downloaded: Some(done),
                                total: Some(total),
                                total_estimate: None,
                            },
                        );
                    }
                }
            }
        }
    };
    control.clear_pid();
    let stderr_tail = stderr_handle.await.ok().flatten();

    if control.cancel.load(std::sync::atomic::Ordering::SeqCst) {
        svc.flush().await;
        remove_dir_quiet(&task_dir).await;
        svc.set_state(&row.id, task::STATE_CANCELLED).await;
        return;
    }
    if control.pause.load(std::sync::atomic::Ordering::SeqCst) {
        svc.flush().await;
        svc.set_state(&row.id, task::STATE_PAUSED).await;
        return;
    }

    match status {
        Ok(status) if status.success() => {
            let files = list_media_files(&task_dir).await;
            if files.is_empty() {
                svc.fail(&row.id, "gallery-dl 退出成功，但目录里没有文件")
                    .await;
                return;
            }
            svc.flush().await;
            svc.ingest_many(&row.id, &files).await;
        }
        Ok(status) => {
            let message = stderr_tail
                .unwrap_or_else(|| format!("gallery-dl 退出码 {:?}", status.code()));
            svc.fail(&row.id, &message).await;
        }
        Err(error) => {
            svc.fail(&row.id, &format!("等待 gallery-dl 失败: {error}"))
                .await;
        }
    }
}

fn strip_unc_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

async fn count_files(dir: &Path) -> u64 {
    list_media_files(dir).await.len() as u64
}

async fn list_media_files(dir: &Path) -> Vec<PathBuf> {
    // 同步 walk：避免 async 递归要 Box::pin。
    let root = dir.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        let mut stack = vec![root];
        while let Some(current) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&current) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    files.push(path);
                } else if path.is_dir() {
                    stack.push(path);
                }
            }
        }
        files.sort();
        files
    })
    .await
    .unwrap_or_default()
}

async fn remove_dir_quiet(dir: &Path) {
    if dir.exists() {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dump_json_skips_meta_lines() {
        let text = r#"
{"category":"pixiv","subcategory":"user"}
{"url":"https://i.pximg.net/a.jpg","filename":"001","extension":"jpg"}
{"url":"https://i.pximg.net/b.png","filename":"002","extension":"png"}
"#;
        let items = parse_dump_json(text);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].extension.as_deref(), Some("jpg"));
        let content = to_probe_content("https://www.pixiv.net/users/1", &items);
        assert_eq!(content.entry_count, 2);
        assert_eq!(content.items.len(), 2);
        assert_eq!(content.items[0].index, 1);
        assert_eq!(content.items[0].file_name, "001");
        assert_eq!(content.items[1].url, "https://i.pximg.net/b.png");
    }
}
