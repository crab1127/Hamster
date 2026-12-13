//! aria2-next CLI 下载执行器（迭代 30）。
//!
//! 进度方案 C：轮询目标文件大小（分段下载时略高估，最终准确）。
//! stdout/stderr 仍丢弃——capture 却不消费会堵满 pipe 卡死进程。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use model_runtime::{ProgressLine, ToolId};
use tokio::sync::OwnedSemaphorePermit;

use super::{task, CollectService};

const PROGRESS_TICK: Duration = Duration::from_millis(500);

/// 拿一个已 `preparing` 的 aria2 任务跑到底。
pub async fn run(svc: &Arc<CollectService>, row: task::TaskRow, permit: OwnedSemaphorePermit) {
    execute(svc, &row).await;
    svc.drop_control(&row.id);
    drop(permit);
    svc.pump();
}

async fn execute(svc: &Arc<CollectService>, row: &task::TaskRow) {
    let Some(aria2) = svc.tools().executable(ToolId::Aria2) else {
        svc.fail(
            &row.id,
            "还缺 aria2-next：去 设置 → 外部工具 点「下载」。",
        )
        .await;
        return;
    };

    let task_dir = svc.aria2_task_dir(&row.id);
    if let Err(error) = tokio::fs::create_dir_all(&task_dir).await {
        svc.fail(&row.id, &format!("创建下载目录失败: {error}")).await;
        return;
    }

    let out_name = filename_hint(&row.url, row.title.as_deref());
    let args = build_args(&task_dir, &out_name, &row.url);
    let total_hint = probe_content_length(&row.url).await;

    let control = svc.control_for(&row.id);
    svc.seed_live(&row.id, row.progress as f32);
    if let Some(total) = total_hint {
        // 先把总量写进内存，轮询字节时进度条才有分母。
        svc.on_progress(
            &row.id,
            &ProgressLine {
                status: "downloading".into(),
                file: Some(out_name.clone()),
                downloaded: Some(row.bytes_downloaded.max(0) as u64),
                total: Some(total),
                total_estimate: None,
            },
        );
    }

    tracing::debug!(
        task_id = %row.id,
        exe = %aria2.display(),
        args = ?args,
        total_hint,
        "启动 aria2-next"
    );

    let mut command = tokio::process::Command::new(&aria2);
    command
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            svc.fail(&row.id, &format!("启动 aria2-next 失败: {error}"))
                .await;
            return;
        }
    };
    if let Some(pid) = child.id() {
        control.set_pid(pid);
    }
    svc.set_state(&row.id, task::STATE_DOWNLOADING).await;

    let status = {
        let mut ticker = tokio::time::interval(PROGRESS_TICK);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                status = child.wait() => break status,
                _ = ticker.tick() => {
                    if let Some((done, total)) = poll_bytes(&task_dir, &out_name, total_hint).await {
                        svc.on_progress(
                            &row.id,
                            &ProgressLine {
                                status: "downloading".into(),
                                file: Some(out_name.clone()),
                                downloaded: Some(done),
                                total,
                                total_estimate: None,
                            },
                        );
                    }
                }
            }
        }
    };
    control.clear_pid();

    if control.cancel.load(std::sync::atomic::Ordering::SeqCst) {
        svc.flush().await;
        cleanup_task_dir(&task_dir).await;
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
            match find_downloaded_file(&task_dir, &out_name).await {
                Some(path) => {
                    svc.flush().await;
                    // 原地登记（managed，路径在库内）：文件路径就是素材路径，不能删任务目录。
                    svc.ingest(&row.id, &path.to_string_lossy()).await;
                    remove_aria2_sidecars(&task_dir).await;
                }
                None => {
                    svc.fail(&row.id, "aria2 退出成功，但下载目录里没有找到文件")
                        .await;
                }
            }
        }
        Ok(status) => {
            svc.fail(
                &row.id,
                &format!("aria2-next 退出码 {:?}", status.code()),
            )
            .await;
        }
        Err(error) => {
            svc.fail(&row.id, &format!("等待 aria2 进程失败: {error}"))
                .await;
        }
    }
}

fn build_args(dir: &Path, out_name: &str, url: &str) -> Vec<String> {
    let dir = strip_unc_prefix(dir);
    vec![
        format!("--dir={}", dir.display()),
        format!("--out={out_name}"),
        "--continue=true".to_string(),
        "--max-connection-per-server=8".to_string(),
        "--split=8".to_string(),
        "--min-split-size=1M".to_string(),
        "--file-allocation=none".to_string(),
        "--retry-wait=2".to_string(),
        "--max-tries=5".to_string(),
        "--console-log-level=error".to_string(),
        "--summary-interval=0".to_string(),
        url.to_string(),
    ]
}

/// MinGW 编译的 aria2c 解析不了 `\\?\` 前缀（rayburst 同坑）。
fn strip_unc_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

fn filename_hint(url: &str, title: Option<&str>) -> String {
    if let Some(title) = title.map(str::trim).filter(|value| !value.is_empty()) {
        let sanitized = sanitize_filename(title);
        if !sanitized.is_empty() && sanitized != "_" {
            if Path::new(&sanitized).extension().is_none() {
                if let Some(ext) = url_extension(url) {
                    return format!("{sanitized}.{ext}");
                }
            }
            return sanitized;
        }
    }

    if let Some(name) = url_basename(url) {
        let sanitized = sanitize_filename(&name);
        if !sanitized.is_empty() && sanitized != "_" {
            return sanitized;
        }
    }
    "download.bin".to_string()
}

fn url_basename(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let name = path.rsplit('/').next().unwrap_or("");
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

fn url_extension(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
}

fn sanitize_filename(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => out.push('_'),
            c if c.is_control() => out.push('_'),
            c => out.push(c),
        }
    }
    let trimmed = out.trim().trim_matches('.');
    if trimmed.is_empty() {
        "_".to_string()
    } else {
        trimmed.chars().take(180).collect()
    }
}

/// 轻量 HEAD 拿 Content-Length；失败就返回 None，进度仍可显示已下载字节。
async fn probe_content_length(url: &str) -> Option<u64> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .ok()?;
    let response = client.head(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.content_length().filter(|n| *n > 0)
}

async fn poll_bytes(dir: &Path, preferred: &str, total_hint: Option<u64>) -> Option<(u64, Option<u64>)> {
    let preferred_path = dir.join(preferred);
    let mut done = file_len(&preferred_path).await.unwrap_or(0);
    // 分段未合并时可能只有 `.aria2` / 临时碎片；也把目录里非控制文件算上。
    if done == 0 {
        done = dir_download_bytes(dir).await;
    } else {
        // 主文件 + 同名 `.aria2` 控制文件不算进进度（那是元数据）。
    }
    if done == 0 {
        return None;
    }
    let total = total_hint.map(|t| t.max(done));
    Some((done, total))
}

async fn dir_download_bytes(dir: &Path) -> u64 {
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return 0;
    };
    let mut total = 0u64;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(".aria2") {
            continue;
        }
        if let Ok(meta) = entry.metadata().await {
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

async fn file_len(path: &Path) -> Option<u64> {
    tokio::fs::metadata(path).await.ok().map(|meta| meta.len())
}

async fn find_downloaded_file(dir: &Path, preferred: &str) -> Option<PathBuf> {
    let preferred_path = dir.join(preferred);
    if file_ready(&preferred_path).await {
        return Some(preferred_path);
    }

    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    let mut candidates = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(".aria2") || name.ends_with(".part") {
            continue;
        }
        if file_ready(&path).await {
            candidates.push(path);
        }
    }
    candidates.sort_by_key(|path| {
        std::fs::metadata(path)
            .map(|meta| std::cmp::Reverse(meta.len()))
            .unwrap_or(std::cmp::Reverse(0))
    });
    candidates.into_iter().next()
}

async fn file_ready(path: &Path) -> bool {
    match tokio::fs::metadata(path).await {
        Ok(meta) => meta.is_file() && meta.len() > 0,
        Err(_) => false,
    }
}

async fn cleanup_task_dir(dir: &Path) {
    if dir.exists() {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
}

async fn remove_aria2_sidecars(dir: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(".aria2") {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_unc_prefix_on_windows_paths() {
        let path = PathBuf::from(r"\\?\D:\data\downloads\task");
        assert_eq!(
            strip_unc_prefix(&path),
            PathBuf::from(r"D:\data\downloads\task")
        );
        let normal = PathBuf::from(r"D:\data\downloads\task");
        assert_eq!(strip_unc_prefix(&normal), normal);
    }

    #[test]
    fn filename_from_url_keeps_extension() {
        let name = filename_hint("https://cdn.example.com/files/a%20b.pdf?x=1", None);
        assert!(name.ends_with(".pdf"), "{name}");
        assert!(!name.contains('?'));
    }

    #[test]
    fn sanitize_replaces_illegal_chars() {
        assert_eq!(sanitize_filename("a/b:c*.txt"), "a_b_c_.txt");
    }
}
