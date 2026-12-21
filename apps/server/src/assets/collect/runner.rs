//! 下载任务的执行器：起 yt-dlp 进程、读进度、按控制位收尾（迭代 18 / D-061）。
//!
//! 迭代 30：`engine=aria2` 的任务交给 `aria2_runner`，本文件只跑 yt-dlp。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::SystemTime,
};

use model_runtime::{parse_done_line, parse_progress_line, ToolId};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::OwnedSemaphorePermit,
};

use super::{aria2_runner, gallery, screenshot_runner, task, CollectService};

/// 拿一个已 `preparing` 的任务跑到底。返回时保证状态已落库、许可已释放。
pub async fn run(svc: &Arc<CollectService>, row: task::TaskRow, permit: OwnedSemaphorePermit) {
    if row.engine == task::ENGINE_ARIA2 {
        aria2_runner::run(svc, row, permit).await;
        return;
    }
    if row.engine == task::ENGINE_HTTP {
        super::http_runner::run(svc, row, permit).await;
        return;
    }
    if row.engine == task::ENGINE_GALLERYDL {
        gallery::run(svc, row, permit).await;
        return;
    }
    if row.engine == task::ENGINE_SCREENSHOT {
        screenshot_runner::run(svc, row, permit).await;
        return;
    }
    if row.engine == task::ENGINE_FFMPEG {
        super::live_runner::run(svc, row, permit).await;
        return;
    }

    execute(svc, &row).await;
    svc.drop_control(&row.id);
    // 许可在函数末尾释放；随后立刻看看队列里还在排队的任务
    drop(permit);
    svc.pump();
}

async fn execute(svc: &Arc<CollectService>, row: &task::TaskRow) {
    let Ok(lib) = svc.resolve_library(&row.library_id).await else {
        svc.fail(row_id(row), "目标库不存在或未打开").await;
        return;
    };
    let download_dir = svc.download_dir_for(&lib);

    let Some(ytdlp) = svc.tools().executable(ToolId::YtDlp) else {
        svc.fail(row_id(row), "还缺 yt-dlp：去 设置 → 外部工具 点「下载」。")
            .await;
        return;
    };

    let quality = super::quality_of(row);
    let ffmpeg_dir = svc.tools().ffmpeg_dir();
    if quality.needs_ffmpeg() && ffmpeg_dir.is_none() {
        svc.fail(row_id(row), "仅音频需要 ffmpeg：去 设置 → 外部工具 安装。")
            .await;
        return;
    }

    if let Err(error) = tokio::fs::create_dir_all(&download_dir).await {
        svc.fail(row_id(row), &format!("创建下载目录失败: {error}"))
            .await;
        return;
    }

    let control = svc.control_for(&row.id);
    // 接着上次的进度显示（`.part` 里已有字节），否则界面会先掉回 0
    svc.seed_live(&row.id, &row.library_id, row.progress as f32);

    // 字幕先落暂存目录：yt-dlp 用 video id 命名，入库拿到 asset_id 后才定终名（D-066）
    let subtitle_dir = svc.subtitle_staging_dir_for(&lib, &row.id);
    if let Err(error) = tokio::fs::create_dir_all(&subtitle_dir).await {
        tracing::warn!(task_id = row_id(row), %error, "创建字幕暂存目录失败，本轮不下字幕");
    }
    let subtitle_dir = subtitle_dir.exists().then_some(subtitle_dir);

    // 下载阶段固定用 id 模板：自定义中文名留到完成后改名，避免进度行带非 ASCII。
    // 原站 Cookie 走按域限定的临时文件（`--cookies`）：不拼进 `--add-header`，
    // 避免随重定向带到第三方 CDN，也不出现在进程命令行里。
    let cookie_file = download::TempCookieFile::create(&row.url, row.cookie.as_deref());
    // 其余原站请求头（Referer）继续透传，防盗链依赖它。
    let extra_headers: Vec<(String, String)> = [("Referer", row.referer.as_deref())]
        .into_iter()
        .filter_map(|(name, value)| {
            let value = value?.trim();
            if value.is_empty() || value.contains('\r') || value.contains('\n') {
                return None;
            }
            Some((name.to_string(), value.to_string()))
        })
        .collect();
    let args = download::download_args_with_headers(
        &row.url,
        quality,
        &download_dir,
        ffmpeg_dir.as_deref(),
        subtitle_dir.as_deref(),
        // probe 选定的格式（D-079）：续传 / 重试都沿用，不能被降回 best。
        row.format_id.as_deref(),
        None,
        &extra_headers,
        cookie_file.path(),
    );

    // debug 级别留一份完整参数：出问题时能直接照着复现，不用猜
    tracing::debug!(
        task_id = row_id(row),
        exe = %ytdlp.display(),
        args = ?args,
        "启动 yt-dlp"
    );
    let mut command = tokio::process::Command::new(&ytdlp);
    command
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            svc.fail(row_id(row), &format!("启动 yt-dlp 失败: {error}"))
                .await;
            return;
        }
    };
    if let Some(pid) = child.id() {
        control.set_pid(pid);
    }
    svc.set_state(row_id(row), task::STATE_DOWNLOADING).await;

    // stdout / stderr 先各取一份，再把 stderr 交给独立任务读——child 要留给 wait()
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    // stderr 单独读：yt-dlp 的失败原因只在这里
    let stderr_handle = tokio::spawn(async move {
        let mut last_error = None;
        // 最后一句非空 stderr：退出码非 0 又没打 `ERROR:` 前缀时，这是唯一的失败线索
        let mut tail: Option<String> = None;
        if let Some(stderr) = stderr {
            let mut reader = BufReader::new(stderr);
            while let Some(line) = read_lossy_line(&mut reader).await {
                tracing::debug!(line = %line, "yt-dlp stderr");
                if let Some(message) = model_runtime::parse_error_line(&line) {
                    last_error = Some(message);
                } else if !line.trim().is_empty() {
                    tail = Some(line.trim().to_string());
                }
            }
        }
        (last_error, tail)
    });

    let mut final_path: Option<String> = None;
    if let Some(stdout) = stdout {
        let mut reader = BufReader::new(stdout);
        while let Some(line) = read_lossy_line(&mut reader).await {
            if let Some(path) = parse_done_line(&line) {
                final_path = Some(path);
                continue;
            }
            if let Some(progress) = parse_progress_line(&line) {
                svc.on_progress(row_id(row), &progress);
            }
        }
    }

    let status = child.wait().await;
    control.clear_pid();
    let (parsed_error, stderr_tail) = stderr_handle.await.ok().unwrap_or((None, None));
    let stderr_message = parsed_error.or(stderr_tail);

    // 控制位优先于进程退出码：暂停/取消本来就会让退出码非 0
    if control.cancel.load(std::sync::atomic::Ordering::SeqCst) {
        svc.flush().await;
        svc.cleanup_partials(row).await;
        svc.set_state(row_id(row), task::STATE_CANCELLED).await;
        return;
    }
    if control.pause.load(std::sync::atomic::Ordering::SeqCst) {
        // 保留 `.part` 与已记录进度，用户点继续会从断点接着下
        svc.flush().await;
        svc.set_state(row_id(row), task::STATE_PAUSED).await;
        return;
    }

    match status {
        Ok(status) if status.success() => {
            let path = match final_path {
                Some(path) => Some(path),
                None => find_output_fallback(&download_dir, row).await,
            };
            match path {
                Some(path) => {
                    svc.flush().await;
                    let path = promote_download_name(&path, row).await;
                    svc.ingest(row_id(row), &path).await;
                }
                None => {
                    svc.fail(row_id(row), "下载进程正常结束，但没有拿到最终文件路径")
                        .await
                }
            }
        }
        Ok(status) => {
            let message =
                stderr_message.unwrap_or_else(|| format!("yt-dlp 退出码 {:?}", status.code()));
            svc.fail(row_id(row), &message).await;
        }
        Err(error) => {
            svc.fail(row_id(row), &format!("等待下载进程失败: {error}"))
                .await
        }
    }
}

fn row_id(row: &task::TaskRow) -> &str {
    &row.id
}

/// 从 URL / video_id 抽出可在文件名里匹配的片段（B 站 BV、YouTube id）。
fn media_id_hint(row: &task::TaskRow) -> Option<String> {
    if let Some(id) = row
        .video_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        return Some(id.to_string());
    }
    let url = row.url.as_str();
    if let Some(start) = url.find("BV") {
        let id: String = url[start..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect();
        if id.len() >= 10 {
            return Some(id);
        }
    }
    if let Some(idx) = url.find("watch?v=") {
        let rest = &url[idx + "watch?v=".len()..];
        let id: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if !id.is_empty() {
            return Some(id);
        }
    }
    None
}

fn is_media_output(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".part") || lower.ends_with(".ytdl") {
        return false;
    }
    [
        ".mp4", ".mkv", ".webm", ".m4a", ".mp3", ".opus", ".flac", ".mov", ".avi", ".flv", ".ts",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

/// 按字节读一行再宽松解码。yt-dlp 在中文 Windows 管道上可能吐 GBK；
/// `lines()` 遇到非法 UTF-8 会直接停读，读端一关，子进程再写 stdout 就会 Errno 22。
async fn read_lossy_line<R>(reader: &mut BufReader<R>) -> Option<String>
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut buf = Vec::new();
    match reader.read_until(b'\n', &mut buf).await {
        Ok(0) => None,
        Ok(_) => {
            let line = String::from_utf8_lossy(&buf);
            Some(line.trim_end_matches(['\r', '\n']).to_string())
        }
        Err(_) => None,
    }
}

/// 下载完成后把 `id.ext` 改成过滤后的标题名；改名失败就继续用原路径入库。
async fn promote_download_name(path: &str, row: &task::TaskRow) -> String {
    let src = PathBuf::from(path);
    let Some(parent) = src.parent() else {
        return path.to_string();
    };
    let ext = src
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("mp4");
    let media_id = src
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(str::to_string)
        .or_else(|| media_id_hint(row));
    let dest_name = download::display_media_filename(
        row.file_name.as_deref(),
        row.title.as_deref(),
        media_id.as_deref(),
        ext,
    );
    let current_name = src.file_name().and_then(|name| name.to_str()).unwrap_or("");
    if dest_name == current_name {
        return path.to_string();
    }
    let dest = unique_download_path(parent, &dest_name);
    match tokio::fs::rename(&src, &dest).await {
        Ok(()) => dest.to_string_lossy().into_owned(),
        Err(error) => {
            tracing::warn!(
                from = %src.display(),
                to = %dest.display(),
                %error,
                "下载完成后改中文名失败，继续用原文件入库"
            );
            path.to_string()
        }
    }
}

fn unique_download_path(dir: &Path, filename: &str) -> PathBuf {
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

/// `after_move` / `after_video` 都没打出路径时：按 id 扫下载目录，取最大的成品文件。
async fn find_output_fallback(dir: &Path, row: &task::TaskRow) -> Option<String> {
    let hint = media_id_hint(row)?;
    let mut entries = tokio::fs::read_dir(dir).await.ok()?;
    let mut best: Option<(u64, SystemTime, PathBuf)> = None;

    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.contains(&hint) || !is_media_output(&name) {
            continue;
        }
        let meta = entry.metadata().await.ok()?;
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        if len < 1024 {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let path = entry.path();
        let replace = match &best {
            None => true,
            Some((best_len, best_mod, _)) => {
                len > *best_len || (len == *best_len && modified > *best_mod)
            }
        };
        if replace {
            best = Some((len, modified, path));
        }
    }

    let (_, _, path) = best?;
    tracing::info!(
        task_id = %row.id,
        path = %path.display(),
        "yt-dlp 未打印完成路径，已用目录扫描回落"
    );
    Some(path.to_string_lossy().into_owned())
}
