//! 直播录制执行器：用任务里带过来的拉流地址跑 ffmpeg `-c copy`。
//!
//! FLV 写成 `.flv`，m3u8 写成 `.ts`；结束或暂停后封装成 mp4 再入库。
//! 暂停视为结束本场并保存已录内容，直播流不能按点播方式断点续传。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use download::{container_for, record_args, remux_mp4_args, RecordRequest, MIN_RECORD_BYTES};
use model_runtime::ToolId;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::OwnedSemaphorePermit,
};

use super::{task, CollectService};

const STOP_WAIT: Duration = Duration::from_secs(8);
const POLL: Duration = Duration::from_millis(200);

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
    let Some(ffmpeg) = svc.tools().executable(ToolId::Ffmpeg) else {
        svc.fail(&row.id, "直播录制需要 ffmpeg：去 设置 → 外部工具 安装。")
            .await;
        return;
    };
    let Some(stream_url) = row
        .stream_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        svc.fail(&row.id, "直播任务缺少拉流地址，请重新解析后再录制")
            .await;
        return;
    };
    if crate::assets::import::ensure_public_url(stream_url)
        .await
        .is_err()
    {
        svc.fail(&row.id, "拉流地址不是可访问的公网链接").await;
        return;
    }

    let task_dir = svc.aria2_task_dir_for(&lib, &row.id);
    if let Err(error) = tokio::fs::create_dir_all(&task_dir).await {
        svc.fail(&row.id, &format!("创建录制目录失败: {error}"))
            .await;
        return;
    }

    let container = container_for(row.stream_protocol.as_deref(), row.extension.as_deref());
    let part_path = task_dir.join(format!("recording.{}.part", container.ext()));
    let recorded_path = task_dir.join(format!("recording.{}", container.ext()));
    let referer = row
        .referer
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(row.url.as_str());
    let args = record_args(&RecordRequest {
        stream_url,
        output: &part_path.to_string_lossy(),
        container,
        referer: Some(referer),
        user_agent: row.user_agent.as_deref(),
        cookie: row.cookie.as_deref(),
    });

    tracing::debug!(task_id = %row.id, args = ?args, "启动直播录制");
    let mut command = tokio::process::Command::new(&ffmpeg);
    command
        .args(&args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            svc.fail(&row.id, &format!("启动 ffmpeg 失败: {error}"))
                .await;
            return;
        }
    };
    let control = svc.control_for(&row.id);
    if let Some(pid) = child.id() {
        control.set_pid(pid);
    }
    svc.seed_live(&row.id, &row.library_id, row.progress as f32);
    svc.set_state(&row.id, task::STATE_DOWNLOADING).await;

    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stderr_handle = tokio::spawn(async move {
        let mut tail = None;
        if let Some(stderr) = stderr {
            let mut reader = BufReader::new(stderr);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line).await {
                    Ok(0) => break,
                    Ok(_) => {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() {
                            tail = Some(trimmed.to_string());
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        tail
    });

    if let Some(stdout) = stdout {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        loop {
            if control.cancel.load(std::sync::atomic::Ordering::SeqCst)
                || control.pause.load(std::sync::atomic::Ordering::SeqCst)
            {
                request_stop(&mut stdin).await;
                break;
            }
            line.clear();
            tokio::select! {
                read = reader.read_line(&mut line) => {
                    match read {
                        Ok(0) => break,
                        Ok(_) => {
                            let bytes = download::parse_progress_bytes(&line);
                            let duration = download::parse_progress_duration_ms(&line);
                            if bytes.is_some() || duration.is_some() {
                                svc.on_live_progress(
                                    &row.id,
                                    bytes,
                                    duration,
                                    &part_path.to_string_lossy(),
                                );
                            }
                        }
                        Err(_) => break,
                    }
                }
                _ = tokio::time::sleep(POLL) => {}
            }
        }
    } else {
        loop {
            if control.cancel.load(std::sync::atomic::Ordering::SeqCst)
                || control.pause.load(std::sync::atomic::Ordering::SeqCst)
            {
                request_stop(&mut stdin).await;
                break;
            }
            if child.try_wait().ok().flatten().is_some() {
                break;
            }
            tokio::time::sleep(POLL).await;
        }
    }

    let status = match tokio::time::timeout(STOP_WAIT, child.wait()).await {
        Ok(status) => status,
        Err(_) => {
            if let Some(pid) = child.id() {
                super::kill_tree(pid);
            }
            child.wait().await
        }
    };
    control.clear_pid();
    let stderr_tail = stderr_handle.await.ok().flatten();

    if control.cancel.load(std::sync::atomic::Ordering::SeqCst) {
        svc.flush().await;
        svc.cleanup_partials(row).await;
        svc.set_state(&row.id, task::STATE_CANCELLED).await;
        return;
    }

    let recorded = finalize_part(&part_path, &recorded_path).await;
    let bytes = recorded
        .as_ref()
        .and_then(|path| std::fs::metadata(path).ok())
        .map(|meta| meta.len())
        .unwrap_or(0);

    if control.pause.load(std::sync::atomic::Ordering::SeqCst) && bytes < MIN_RECORD_BYTES {
        svc.flush().await;
        svc.set_state(&row.id, task::STATE_PAUSED).await;
        return;
    }

    if bytes < MIN_RECORD_BYTES {
        let message = stderr_tail.unwrap_or_else(|| match status {
            Ok(status) => format!(
                "直播录制结束但没有可用内容，ffmpeg 退出码 {:?}",
                status.code()
            ),
            Err(error) => format!("等待录制进程失败: {error}"),
        });
        svc.fail(&row.id, &message).await;
        return;
    }

    let recorded = recorded.expect("bytes checked");
    svc.flush().await;
    match remux_to_mp4(&ffmpeg, &recorded, &task_dir).await {
        Ok(mp4) => {
            let named = promote_live_name(&mp4, row).await;
            svc.ingest(&row.id, &named).await;
        }
        Err(error) => {
            tracing::warn!(task_id = %row.id, %error, "直播封装 mp4 失败，改用原始录制文件入库");
            let named = promote_live_name(&recorded, row).await;
            svc.ingest(&row.id, &named).await;
        }
    }
}

async fn request_stop(stdin: &mut Option<tokio::process::ChildStdin>) {
    if let Some(stdin) = stdin.as_mut() {
        let _ = stdin.write_all(b"q").await;
        let _ = stdin.flush().await;
    }
}

async fn finalize_part(part: &Path, dest: &Path) -> Option<PathBuf> {
    if dest.exists() {
        return Some(dest.to_path_buf());
    }
    if !part.exists() {
        return None;
    }
    match tokio::fs::rename(part, dest).await {
        Ok(()) => Some(dest.to_path_buf()),
        Err(_) => Some(part.to_path_buf()),
    }
}

async fn remux_to_mp4(ffmpeg: &Path, input: &Path, task_dir: &Path) -> Result<PathBuf, String> {
    let output = task_dir.join("recording.mp4");
    let args = remux_mp4_args(&input.to_string_lossy(), &output.to_string_lossy());
    let mut command = tokio::process::Command::new(ffmpeg);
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
    let result = command
        .output()
        .await
        .map_err(|error| format!("启动封装失败: {error}"))?;
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr);
        return Err(stderr.trim().to_string());
    }
    if !output.exists() {
        return Err("封装完成但没有生成 mp4".to_string());
    }
    Ok(output)
}

async fn promote_live_name(path: &Path, row: &task::TaskRow) -> String {
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("mp4");
    let dest_name = download::display_media_filename(
        row.file_name.as_deref(),
        row.title.as_deref(),
        row.format_id.as_deref(),
        ext,
    );
    let dest = path
        .parent()
        .map(|dir| unique_path(dir, &dest_name))
        .unwrap_or_else(|| path.to_path_buf());
    if dest != path {
        if tokio::fs::rename(path, &dest).await.is_err() {
            return path.to_string_lossy().into_owned();
        }
    }
    dest.to_string_lossy().into_owned()
}

fn unique_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(filename)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(filename);
    let ext = Path::new(filename)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("");
    for index in 2..1000 {
        let name = if ext.is_empty() {
            format!("{stem} ({index})")
        } else {
            format!("{stem} ({index}).{ext}")
        };
        let path = dir.join(name);
        if !path.exists() {
            return path;
        }
    }
    candidate
}
