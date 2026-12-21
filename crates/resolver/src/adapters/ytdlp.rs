//! yt-dlp Resolver：解析站点页面、播放列表与直播。
//!
//! 这里只负责「跑一次解析进程 + 把结果标准化」；工具安装、任务表、入库都不在此处。

use std::path::PathBuf;

use async_trait::async_trait;
use hdm_api_contract::{DirectContent, MediaType, ProbeFormatDTO, YtdlpContent};

use crate::{
    error::ResolverError,
    types::{
        LiveStatus, PlaylistEntry, ProbeResult, QualityOption, ResolverCapabilities,
        ResolverContext, ResolverPayload, ResolverRequest, RESOLVER_YTDLP,
    },
    MediaResolver,
};

pub struct YtdlpResolver;

#[async_trait]
impl MediaResolver for YtdlpResolver {
    fn id(&self) -> &'static str {
        RESOLVER_YTDLP
    }

    fn capabilities(&self) -> ResolverCapabilities {
        ResolverCapabilities {
            probe: true,
            download: true,
            playlist: true,
            live: true,
            quality_options: true,
        }
    }

    async fn probe(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<ProbeResult, ResolverError> {
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ResolverError::InvalidRequest("缺少链接 url".to_string()));
        }
        let url = download::validate_url(raw).map_err(ResolverError::InvalidRequest)?;
        let exe: PathBuf = ctx
            .ytdlp
            .clone()
            .ok_or_else(|| ResolverError::tool_missing("yt-dlp"))?;

        // Cookie 走按域限定的临时文件，不拼进 --add-header（避免带到第三方 CDN / 进程命令行）。
        let cookie_file =
            download::TempCookieFile::create(&url, download::cookie_header_value(&request.headers));
        let args = download::probe_args_with_cookie(&url, &request.headers, cookie_file.path());
        let started = std::time::Instant::now();

        let mut command = tokio::process::Command::new(&exe);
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

        let output = match tokio::time::timeout(ctx.ytdlp_timeout, command.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => {
                return Err(ResolverError::upstream(format!(
                    "启动 yt-dlp 失败: {error}"
                )))
            }
            Err(_) => return Err(ResolverError::timeout(ctx.ytdlp_timeout.as_secs())),
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let info = download::parse_probe_json(&stdout)
            .ok_or_else(|| ResolverError::upstream(describe_failure(&stderr)))?;

        to_probe_result(&info, &url, started.elapsed().as_millis() as u64, false)
    }

    async fn list_playlist(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<Vec<PlaylistEntry>, ResolverError> {
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ResolverError::InvalidRequest(
                "缺少播放列表 url".to_string(),
            ));
        }
        let url = download::validate_url(raw).map_err(ResolverError::InvalidRequest)?;
        let exe: PathBuf = ctx
            .ytdlp
            .clone()
            .ok_or_else(|| ResolverError::tool_missing("yt-dlp"))?;

        let cookie_file =
            download::TempCookieFile::create(&url, download::cookie_header_value(&request.headers));
        let args =
            download::flat_playlist_args_with_cookie(&url, &request.headers, cookie_file.path());
        let mut command = tokio::process::Command::new(&exe);
        command
            .args(&args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            command.creation_flags(0x0800_0000);
        }

        let output = match tokio::time::timeout(ctx.ytdlp_timeout, command.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => {
                return Err(ResolverError::upstream(format!(
                    "启动 yt-dlp 失败: {error}"
                )))
            }
            Err(_) => return Err(ResolverError::timeout(ctx.ytdlp_timeout.as_secs())),
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let entries = parse_playlist_output(&stdout);
        if entries.is_empty() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if !stderr.trim().is_empty() {
                return Err(ResolverError::upstream(describe_failure(&stderr)));
            }
        }
        Ok(entries)
    }

    async fn check_live(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<LiveStatus, ResolverError> {
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ResolverError::InvalidRequest("缺少直播间 url".to_string()));
        }
        let url = download::validate_url(raw).map_err(ResolverError::InvalidRequest)?;
        let exe: PathBuf = ctx
            .ytdlp
            .clone()
            .ok_or_else(|| ResolverError::tool_missing("yt-dlp"))?;

        // 复用 probe 参数（--dump-single-json --skip-download）拿状态，
        // 不真正起下载：录制由调度器在确认开播后再创建任务。
        let cookie_file =
            download::TempCookieFile::create(&url, download::cookie_header_value(&request.headers));
        let args = download::probe_args_with_cookie(&url, &request.headers, cookie_file.path());
        let mut command = tokio::process::Command::new(&exe);
        command
            .args(&args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            command.creation_flags(0x0800_0000);
        }

        let output = match tokio::time::timeout(ctx.ytdlp_timeout, command.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => {
                return Err(ResolverError::upstream(format!(
                    "启动 yt-dlp 失败: {error}"
                )))
            }
            Err(_) => return Err(ResolverError::timeout(ctx.ytdlp_timeout.as_secs())),
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let parsed = parse_live_status(&stdout);
        if parsed != LiveStatus::Unknown {
            return Ok(parsed);
        }
        // 很多站点未开播/已结束时 yt-dlp 直接报错，不带 JSON；按报错语义归类。
        if let Some(status) = classify_live_error(&stderr) {
            return Ok(status);
        }
        if output.status.success() && download::parse_probe_json(&stdout).is_some() {
            // 能解析出普通媒体信息但没有 live_status：这是录播页，不是正在直播的房间。
            return Ok(LiveStatus::NotLive);
        }
        Err(ResolverError::upstream(describe_failure(&stderr)))
    }
}

/// 把 `--flat-playlist --dump-json` 的逐行输出转成条目。
///
/// 去重键 `id` 优先用 yt-dlp 的 `id`；缺失时退回 URL，保证订阅去重有稳定键。
/// 空行、非 JSON 行、无 id 且无 url 的行直接丢弃（stderr 偶尔混进 stdout）。
pub fn parse_playlist_output(text: &str) -> Vec<PlaylistEntry> {
    let mut seen = std::collections::HashSet::new();
    text.lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if !trimmed.starts_with('{') {
                return None;
            }
            let value: serde_json::Value = serde_json::from_str(trimmed).ok()?;
            let url = value
                .get("webpage_url")
                .and_then(|v| v.as_str())
                .or_else(|| value.get("url").and_then(|v| v.as_str()))
                .unwrap_or("")
                .trim()
                .to_string();
            let raw_id = value
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            // flat 模式下个别站点的条目没有 id，退回 URL 当稳定键。
            let id = if raw_id.is_empty() {
                url.clone()
            } else {
                raw_id.to_string()
            };
            if id.is_empty() || url.is_empty() || !seen.insert(id.clone()) {
                return None;
            }
            let raw_title = value
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let title = if raw_title.is_empty() {
                id.clone()
            } else {
                raw_title.to_string()
            };
            let duration_ms = value
                .get("duration")
                .and_then(|v| v.as_f64())
                .map(|secs| (secs * 1000.0) as i64);
            Some(PlaylistEntry {
                id,
                url,
                title,
                duration_ms,
            })
        })
        .collect()
}

/// 把 yt-dlp 的 `live_status` 字符串映射为统一直播状态。
pub fn map_live_status(raw: Option<&str>) -> LiveStatus {
    match raw
        .map(|value| value.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("is_live") => LiveStatus::Live,
        Some("is_upcoming") => LiveStatus::Upcoming,
        // 刚结束还在收尾，仍按直播中处理，避免录制任务被过早判结束。
        Some("post_live") => LiveStatus::Live,
        Some("was_live") => LiveStatus::Ended,
        Some("not_live" | "offline") => LiveStatus::NotLive,
        _ => LiveStatus::Unknown,
    }
}

/// 从 `--dump-single-json` 输出里读直播状态。读不出来返回 `Unknown`。
pub fn parse_live_status(text: &str) -> LiveStatus {
    let trimmed = text.trim();
    if !trimmed.starts_with('{') {
        return LiveStatus::Unknown;
    }
    let Ok(root) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return LiveStatus::Unknown;
    };
    let target = if root.get("_type").and_then(|v| v.as_str()) == Some("playlist") {
        root.get("entries")
            .and_then(|v| v.as_array())
            .and_then(|list| list.first())
            .unwrap_or(&root)
    } else {
        &root
    };
    if let Some(raw) = target.get("live_status").and_then(|v| v.as_str()) {
        return map_live_status(Some(raw));
    }
    if target.get("is_live").and_then(|v| v.as_bool()) == Some(true) {
        return LiveStatus::Live;
    }
    if target.get("is_upcoming").and_then(|v| v.as_bool()) == Some(true) {
        return LiveStatus::Upcoming;
    }
    LiveStatus::Unknown
}

/// 没开播时 yt-dlp 往往直接报错退出，按常见文案归类为不在播 / 即将开始 / 已结束。
pub fn classify_live_error(stderr: &str) -> Option<LiveStatus> {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("is not currently live")
        || lower.contains("not currently live")
        || lower.contains("streamer is not live")
        || lower.contains("channel is offline")
        || stderr.contains("未开播")
        || stderr.contains("不在直播")
        || stderr.contains("直播间已关闭")
    {
        return Some(LiveStatus::NotLive);
    }
    if lower.contains("will begin")
        || lower.contains("premieres in")
        || lower.contains("upcoming")
        || stderr.contains("即将开始")
        || stderr.contains("尚未开播")
    {
        return Some(LiveStatus::Upcoming);
    }
    if lower.contains("live event has ended")
        || lower.contains("stream has ended")
        || lower.contains("was live")
        || stderr.contains("直播已结束")
    {
        return Some(LiveStatus::Ended);
    }
    None
}

/// `ProbeInfo` → 统一解析结果。公开给单测和未来 playlist/live 适配器复用。
pub fn to_probe_result(
    info: &download::ProbeInfo,
    url: &str,
    elapsed_ms: u64,
    cached: bool,
) -> Result<ProbeResult, ResolverError> {
    let formats: Vec<ProbeFormatDTO> = info
        .formats
        .iter()
        .map(|format| to_format_dto(format, info.is_live))
        .collect();
    let qualities: Vec<QualityOption> = info
        .formats
        .iter()
        .map(|format| to_quality(format, info.is_live))
        .collect();
    let media_type = classify(info, &formats);
    let canonical_url = info.webpage_url.clone().unwrap_or_else(|| url.to_string());
    let title = if info.title.trim().is_empty() {
        url.to_string()
    } else {
        info.title.clone()
    };

    // 图片没有 formats 是正常的，先让它走下面的直链分支。
    if formats.is_empty() && media_type != MediaType::Image && !info.is_playlist && !info.is_live {
        return Err(ResolverError::upstream("yt-dlp 没有可用格式"));
    }

    // yt-dlp 偶尔会把单张图片报成视频；与现有服务端行为保持一致，归到直链。
    if media_type == MediaType::Image {
        let ext = info
            .ext
            .clone()
            .filter(|ext| !ext.trim().is_empty())
            .unwrap_or_else(|| "jpg".to_string());
        let base = download::filename_hint(&canonical_url, Some(&title));
        let file_name = replace_extension(&base, &ext);
        let content = DirectContent {
            url: canonical_url.clone(),
            canonical_url: canonical_url.clone(),
            file_name,
            extension: Some(ext),
            size: None,
            media_type: MediaType::Image,
            cached,
            elapsed_ms,
        };
        return Ok(ProbeResult {
            resolver_id: RESOLVER_YTDLP.to_string(),
            source_url: url.to_string(),
            canonical_url,
            title,
            media_type: MediaType::Image,
            is_playlist: info.is_playlist,
            is_live: info.is_live,
            entry_count: info.entry_count,
            qualities: vec![QualityOption::original()],
            payload: ResolverPayload::Direct(content),
        });
    }

    let content = YtdlpContent {
        url: url.to_string(),
        canonical_url,
        title: title.clone(),
        uploader: info.uploader.clone(),
        duration_ms: info.duration_ms,
        thumbnail_url: info.thumbnail_url.clone(),
        provider: provider_of(info.extractor.as_deref()),
        media_type: media_type.clone(),
        is_playlist: info.is_playlist,
        is_live: info.is_live,
        entry_count: info.entry_count,
        formats,
        cached,
        elapsed_ms,
    };

    Ok(ProbeResult {
        resolver_id: RESOLVER_YTDLP.to_string(),
        source_url: url.to_string(),
        canonical_url: content.canonical_url.clone(),
        title,
        media_type,
        is_playlist: info.is_playlist,
        is_live: info.is_live,
        entry_count: info.entry_count,
        qualities,
        payload: ResolverPayload::Ytdlp(content),
    })
}

fn to_format_dto(format: &download::ProbeFormat, live: bool) -> ProbeFormatDTO {
    ProbeFormatDTO {
        format_id: format.format_id.clone(),
        selector: format.selector_for(live),
        ext: format.ext.clone(),
        height: format.height,
        fps: format.fps,
        vcodec: format.vcodec.clone(),
        acodec: format.acodec.clone(),
        filesize: format.filesize,
        protocol: format.protocol.clone(),
        label: format.label_for(live),
        url: format.url.clone(),
        format_note: format.format_note.clone(),
        audio_ext: format.audio_ext.clone(),
        http_headers: headers_map(&format.http_headers),
    }
}

fn headers_map(headers: &[(String, String)]) -> Option<std::collections::BTreeMap<String, String>> {
    if headers.is_empty() {
        None
    } else {
        Some(headers.iter().cloned().collect())
    }
}

fn to_quality(format: &download::ProbeFormat, live: bool) -> QualityOption {
    let selector = format.selector_for(live);
    QualityOption {
        id: selector.clone(),
        label: format.label_for(live),
        height: format.height.map(|value| value.max(0) as u32),
        fps: format.fps,
        ext: format.ext.clone(),
        filesize: format.filesize.map(|value| value.max(0) as u64),
        protocol: format.protocol.clone(),
        selector,
    }
}

fn classify(info: &download::ProbeInfo, formats: &[ProbeFormatDTO]) -> MediaType {
    if info
        .ext
        .as_deref()
        .is_some_and(|ext| download::is_image_ext(ext))
    {
        return MediaType::Image;
    }
    if !formats.is_empty() {
        let only_audio = formats.iter().all(|format| {
            !format
                .vcodec
                .as_deref()
                .map(|codec| !codec.is_empty() && codec != "none")
                .unwrap_or(false)
        });
        return if only_audio {
            MediaType::Audio
        } else {
            MediaType::Video
        };
    }
    match info.ext.as_deref().map(str::to_ascii_lowercase) {
        Some(ext) if ext == "mp3" || ext == "m4a" || ext == "aac" || ext == "flac" => {
            MediaType::Audio
        }
        Some(_) => MediaType::Video,
        None if info.is_live => MediaType::Video,
        None if info.is_playlist => MediaType::Playlist,
        None => MediaType::Unknown,
    }
}

fn provider_of(extractor: Option<&str>) -> Option<String> {
    let key = extractor?.to_ascii_lowercase();
    if key.contains("bilibili") {
        Some("bilibili".to_string())
    } else if key.contains("youtube") {
        Some("youtube".to_string())
    } else {
        None
    }
}

fn replace_extension(name: &str, ext: &str) -> String {
    let stem = std::path::Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or(name);
    format!("{stem}.{ext}")
}

fn describe_failure(stderr: &str) -> String {
    stderr
        .lines()
        .find_map(download::parse_error_line)
        .or_else(|| {
            stderr
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "这个地址解析不出媒体：可能不是视频页，或站点需要登录".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn format(id: &str, height: Option<i64>, vcodec: &str, acodec: &str) -> download::ProbeFormat {
        download::ProbeFormat {
            format_id: id.to_string(),
            ext: Some("mp4".to_string()),
            height,
            fps: None,
            vcodec: Some(vcodec.to_string()),
            acodec: Some(acodec.to_string()),
            filesize: Some(1024),
            protocol: Some("https".to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn maps_formats_to_qualities() {
        let info = download::ProbeInfo {
            id: "BV1".to_string(),
            title: "测试视频".to_string(),
            extractor: Some("BiliBili".to_string()),
            formats: vec![
                format("137", Some(1080), "avc1", "none"),
                format("140", None, "none", "mp4a"),
            ],
            ..Default::default()
        };
        let result =
            to_probe_result(&info, "https://www.bilibili.com/video/BV1", 12, false).unwrap();
        assert_eq!(result.resolver_id, RESOLVER_YTDLP);
        assert_eq!(result.media_type, MediaType::Video);
        assert_eq!(result.qualities[0].id, "137+ba");
        assert_eq!(result.qualities[1].id, "140");
        match result.payload {
            ResolverPayload::Ytdlp(content) => {
                assert_eq!(content.provider.as_deref(), Some("bilibili"));
                assert_eq!(content.formats[0].selector, "137+ba");
            }
            _ => panic!("应为 yt-dlp 结果"),
        }
    }

    #[test]
    fn live_without_formats_is_allowed() {
        let info = download::ProbeInfo {
            id: "room".to_string(),
            title: "直播".to_string(),
            is_live: true,
            ..Default::default()
        };
        let result = to_probe_result(&info, "https://live.example.com/room", 0, false).unwrap();
        assert!(result.is_live);
        assert_eq!(result.media_type, MediaType::Video);
    }

    #[test]
    fn image_result_becomes_direct_payload() {
        let info = download::ProbeInfo {
            id: "img".to_string(),
            title: "封面".to_string(),
            ext: Some("jpg".to_string()),
            webpage_url: Some("https://cdn.example.com/a.jpg".to_string()),
            ..Default::default()
        };
        let result = to_probe_result(&info, "https://example.com/p", 0, false).unwrap();
        assert_eq!(result.media_type, MediaType::Image);
        match result.payload {
            ResolverPayload::Direct(content) => {
                assert_eq!(content.extension.as_deref(), Some("jpg"));
            }
            _ => panic!("应为直链结果"),
        }
    }

    #[test]
    fn failure_prefers_error_line() {
        let text = "some noise\nERROR: Video unavailable\ntrailing";
        assert_eq!(describe_failure(text), "Video unavailable");
    }

    #[test]
    fn parses_flat_playlist_and_dedupes_by_id() {
        let text = [
            r#"{"id":"BV1","title":"第一集","webpage_url":"https://www.bilibili.com/video/BV1","duration":60}"#,
            "not json",
            r#"{"id":"BV2","title":"","url":"https://www.bilibili.com/video/BV2","duration":120}"#,
            r#"{"id":"BV1","title":"重复","url":"https://www.bilibili.com/video/BV1"}"#,
        ]
        .join("\n");
        let entries = parse_playlist_output(&text);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "BV1");
        assert_eq!(entries[0].title, "第一集");
        assert_eq!(entries[0].duration_ms, Some(60_000));
        assert_eq!(entries[1].id, "BV2");
        assert_eq!(entries[1].title, "BV2", "空标题回退到 id");
    }

    #[test]
    fn playlist_entry_falls_back_to_url_when_id_missing() {
        let text = r#"{"title":"无 id","url":"https://example.com/v/9"}"#;
        let entries = parse_playlist_output(text);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "https://example.com/v/9");
    }

    #[test]
    fn live_status_maps_all_ytdlp_states() {
        assert_eq!(
            parse_live_status(r#"{"id":"r1","title":"t","live_status":"is_live"}"#),
            LiveStatus::Live
        );
        assert_eq!(
            parse_live_status(r#"{"id":"r1","title":"t","live_status":"is_upcoming"}"#),
            LiveStatus::Upcoming
        );
        assert_eq!(
            parse_live_status(r#"{"id":"r1","title":"t","live_status":"post_live"}"#),
            LiveStatus::Live
        );
        assert_eq!(
            parse_live_status(r#"{"id":"r1","title":"t","live_status":"was_live"}"#),
            LiveStatus::Ended
        );
        assert_eq!(
            parse_live_status(r#"{"id":"r1","title":"t","live_status":"not_live"}"#),
            LiveStatus::NotLive
        );
        assert_eq!(parse_live_status("ERROR: not json"), LiveStatus::Unknown);
        // 嵌套 entries 的首条也认
        assert_eq!(
            parse_live_status(
                r#"{"_type":"playlist","entries":[{"id":"r1","live_status":"is_live"}]}"#
            ),
            LiveStatus::Live
        );
        // 部分 extractor 只给布尔字段
        assert_eq!(
            parse_live_status(r#"{"id":"r1","title":"t","is_live":true}"#),
            LiveStatus::Live
        );
    }

    #[test]
    fn live_error_messages_are_classified() {
        assert_eq!(
            classify_live_error("ERROR: This channel is not currently live"),
            Some(LiveStatus::NotLive)
        );
        assert_eq!(
            classify_live_error("[BiliLive] 23142417: Streamer is not live"),
            Some(LiveStatus::NotLive)
        );
        assert_eq!(
            classify_live_error("ERROR: This live event will begin in 2 hours"),
            Some(LiveStatus::Upcoming)
        );
        assert_eq!(
            classify_live_error("ERROR: This live event has ended"),
            Some(LiveStatus::Ended)
        );
        assert_eq!(classify_live_error("ERROR: network timeout"), None);
    }
}
