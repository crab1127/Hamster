//! aria2-next CLI 下载执行器：直链与种子。
//!
//! 进度方案 C：轮询目标文件大小（分段下载时略高估，最终准确）。
//! stdout/stderr 仍丢弃——capture 却不消费会堵满 pipe 卡死进程。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use download::{Aria2Mode, Aria2Request};
use model_runtime::{ProgressLine, ToolId};
use tokio::sync::OwnedSemaphorePermit;

use super::{task, torrent, CollectService};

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

    // 有种子的相对路径 = 种子任务
    let torrent_path = row
        .source_path
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| task_dir.join(name));
    let select_files = task::select_files(row);
    let out_name = if torrent_path.is_some() {
        String::new()
    } else {
        task::output_name(row)
    };
    let (mode, input, total_hint) = match &torrent_path {
        Some(path) => (
            Aria2Mode::Torrent,
            path.to_string_lossy().to_string(),
            torrent_total(path, &select_files).await,
        ),
        None => (
            Aria2Mode::Direct,
            row.url.clone(),
            probe_remote(&row.url, &[])
                .await
                .and_then(|probe| probe.content_length),
        ),
    };
    // 进度行的文件键：种子模式没有固定输出名，用占位键把字节数记在同一槽里。
    let progress_key = if out_name.is_empty() {
        "torrent".to_string()
    } else {
        out_name.clone()
    };

    let referer = svc.referer_of(&row.id);
    let args = download::aria2_build_args(&Aria2Request {
        dir: &task_dir,
        out_name: &out_name,
        url: &input,
        referer: referer.as_deref(),
        mode,
        select_files: &select_files,
    });

    let control = svc.control_for(&row.id);
    svc.seed_live(&row.id, row.progress as f32);
    if let Some(total) = total_hint {
        // 先把总量写进内存，轮询字节时进度条才有分母。
        svc.on_progress(
            &row.id,
            &ProgressLine {
                status: "downloading".into(),
                file: Some(progress_key.clone()),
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
                    let sample = if torrent_path.is_some() {
                        let done = dir_download_bytes(&task_dir).await;
                        (done > 0).then(|| (done, total_hint.map(|total| total.max(done))))
                    } else {
                        poll_bytes(&task_dir, &out_name, total_hint).await
                    };
                    if let Some((done, total)) = sample {
                        svc.on_progress(
                            &row.id,
                            &ProgressLine {
                                status: "downloading".into(),
                                file: Some(progress_key.clone()),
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
            if torrent_path.is_some() {
                finish_torrent(svc, row, &task_dir).await;
                return;
            }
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

/// 种子下载完成：列出所有成品文件逐个入库；单文件时按用户指定的文件名改名。
async fn finish_torrent(svc: &Arc<CollectService>, row: &task::TaskRow, task_dir: &Path) {
    let files = collect_torrent_files(task_dir).await;
    if files.is_empty() {
        svc.fail(&row.id, "aria2 退出成功，但下载目录里没有文件")
            .await;
        return;
    }
    svc.flush().await;
    if files.len() == 1 {
        let path = apply_output_name(&files[0], row).await;
        svc.ingest(&row.id, &path.to_string_lossy()).await;
    } else {
        svc.ingest_many(&row.id, &files).await;
    }
    remove_aria2_sidecars(task_dir).await;
    remove_torrent_source(task_dir, row).await;
}

/// 读取 `.torrent` 算出选中文件的总字节（进度条分母）；失败返回 None。
async fn torrent_total(path: &Path, selected: &[u32]) -> Option<u64> {
    let bytes = tokio::fs::read(path).await.ok()?;
    let meta = torrent::parse(&bytes).ok()?;
    Some(meta.selected_total(selected))
}

/// 单文件产物按用户指定的 `file_name` / `extension` 改名（保留原后缀时由 `output_name` 补齐）。
async fn apply_output_name(path: &Path, row: &task::TaskRow) -> PathBuf {
    if row.file_name.is_none() && row.extension.is_none() {
        return path.to_path_buf();
    }
    let mut desired = task::output_name(row);
    let current_ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_string();
    // 只给了文件名没给后缀：沿用下载下来的真实后缀
    if row.extension.is_none()
        && !current_ext.is_empty()
        && !desired
            .to_ascii_lowercase()
            .ends_with(&format!(".{}", current_ext.to_ascii_lowercase()))
    {
        desired = format!("{desired}.{current_ext}");
    }
    let current_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    if desired == current_name {
        return path.to_path_buf();
    }
    let target = path.with_file_name(&desired);
    match tokio::fs::rename(path, &target).await {
        Ok(()) => target,
        Err(error) => {
            tracing::warn!(
                task_id = %row.id,
                path = %path.display(),
                target = %target.display(),
                %error,
                "种子文件改名失败，沿用原文件名"
            );
            path.to_path_buf()
        }
    }
}

/// 列出种子任务下载出来的所有成品文件（递归，跳过种子本身与 aria2 控制文件）。
async fn collect_torrent_files(dir: &Path) -> Vec<PathBuf> {
    let root = dir.to_path_buf();
    let source = task::TORRENT_SOURCE_NAME.to_string();
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        let mut stack = vec![root];
        while let Some(current) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&current) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if name == source || name.ends_with(".aria2") || name.ends_with(".part") {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() && meta.len() > 0 {
                        files.push(path);
                    }
                }
            }
        }
        files.sort();
        files
    })
    .await
    .unwrap_or_default()
}

/// 轻量 HEAD 拿 Content-Length；失败就返回 None，进度仍可显示已下载字节。
/// 远端响应头探测结果：判型与文件后缀都以响应为准，长度用于进度分母。
#[derive(Debug, Clone, Default)]
pub struct RemoteProbe {
    pub content_type: Option<String>,
    pub content_length: Option<u64>,
}

/// 发 HEAD 取响应头；部分 CDN 拒绝 HEAD（403/405/501）时退回 Range GET，只读响应头不读响应体。
pub async fn probe_remote(url: &str, headers: &[(String, String)]) -> Option<RemoteProbe> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .ok()?;
    let request = |method: reqwest::Method, range: bool| {
        let mut builder = client.request(method, url);
        for (name, value) in headers {
            builder = builder.header(name, value);
        }
        if range {
            builder = builder.header(reqwest::header::RANGE, "bytes=0-0");
        }
        builder.send()
    };

    let response = match request(reqwest::Method::HEAD, false).await {
        Ok(response) if response.status().is_success() => response,
        Ok(response) if matches!(response.status().as_u16(), 403 | 405 | 501) => {
            request(reqwest::Method::GET, true)
                .await
                .ok()
                .filter(|response| response.status().is_success())?
        }
        Err(_) => request(reqwest::Method::GET, true)
            .await
            .ok()
            .filter(|response| response.status().is_success())?,
        _ => return None,
    };

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let content_length = if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        // 206 的 Content-Length 只是分片长度，从 Content-Range 取总大小
        response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit('/').next())
            .and_then(|total| total.trim().parse::<u64>().ok())
            .filter(|total| *total > 0)
    } else {
        response.content_length().filter(|length| *length > 0)
    };

    Some(RemoteProbe {
        content_type,
        content_length,
    })
}

async fn poll_bytes(dir: &Path, preferred: &str, total_hint: Option<u64>) -> Option<(u64, Option<u64>)> {
    let preferred_path = dir.join(preferred);
    let mut done = file_len(&preferred_path).await.unwrap_or(0);
    // 分段未合并时可能只有 `.aria2` / 临时碎片；也把目录里非控制文件算上。
    if done == 0 {
        done = dir_download_bytes(dir).await;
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
        if name.ends_with(".aria2") || name == task::TORRENT_SOURCE_NAME {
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

/// 种子任务完成后删掉暂存的 `.torrent` 源文件，别把任务目录留成垃圾堆。
async fn remove_torrent_source(dir: &Path, row: &task::TaskRow) {
    if let Some(name) = row
        .source_path
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        let _ = tokio::fs::remove_file(dir.join(name)).await;
    }
}
