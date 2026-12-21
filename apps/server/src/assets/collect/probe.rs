//! 链接解析：把用户粘贴的地址交给 yt-dlp 探测可用格式。
//!
//! 为什么不自己写站点解析：yt-dlp 上游有几千个 extractor，站点改版跟着升级即可；
//! 扩展里内置提取器（参考插件 anycdm 的做法）维护成本极高，站点一改版就全废。
//!
//! 分层：`run` 只负责跑进程拿 JSON，`to_content` 负责把 `ProbeInfo` 翻成契约结构。
//! 判型与选择器拼接都在纯函数里，便于单测；进程调用只有 `run` 一处。

use std::{path::Path, time::Duration};

use hdm_api_contract::{DirectContent, MediaType, ProbeFormatDTO, YtdlpContent};
use model_runtime::{parse_probe_json, probe_args, ProbeInfo};

use super::aria2_runner::RemoteProbe;

/// 解析是同步阻塞用户的：B 站单视频约 1s，慢站十几秒。30s 兜住，再长就该报错。
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// 音频后缀：`formats` 为空时靠它判「纯音频直链」。
const AUDIO_EXT: [&str; 12] = [
    "mp3", "m4a", "aac", "flac", "wav", "opus", "ogg", "wma", "aiff", "aif", "weba", "oga",
];

/// 视频文件后缀（仅用于直链媒体大类判定）。
const VIDEO_EXT: [&str; 16] = [
    "mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "3gp", "ogv", "asf", "m2ts", "mts", "vob",
    "f4v", "wmv", "mpg",
];

/// 图片地址判定。
pub fn looks_like_image(url: &str) -> bool {
    download::looks_like_image(url)
}

/// 通用文件直链判定（含图片）。命中走 HTTP/aria2，不跑 yt-dlp（流媒体分片除外）。
pub fn looks_like_direct_file(url: &str) -> bool {
    download::looks_like_direct_file(url) && !download::looks_like_stream(url)
}

/// 后缀是否是图片（白名单只在 `download` 里维护一份）。
pub fn is_image_ext(ext: &str) -> bool {
    download::is_image_ext(ext)
}

/// 直链的媒体大类（展示用；响应 Content-Type 可判定时以响应为准）。
pub fn media_type_of_url(url: &str) -> MediaType {
    let ext = download::url_extension(url).unwrap_or_default();
    if download::is_image_ext(&ext) {
        MediaType::Image
    } else if AUDIO_EXT.contains(&ext.as_str()) {
        MediaType::Audio
    } else if VIDEO_EXT.contains(&ext.as_str()) {
        MediaType::Video
    } else {
        MediaType::Unknown
    }
}

/// 直链（含图片）解析结果。`size` 由调用方 HEAD 得到（失败传 `None`）。
///
/// 判型与后缀都以响应 `Content-Type` 为准（`text/html` 不会走到这里）；
/// 响应没给可用信息时再退回 URL 后缀。
pub fn direct_content(url: &str, size: Option<u64>, content_type: Option<&str>) -> DirectContent {
    let kind = download::classify_content_type(content_type);
    let media_type = match kind {
        download::ResponseKind::Image => MediaType::Image,
        download::ResponseKind::Audio => MediaType::Audio,
        download::ResponseKind::Video => MediaType::Video,
        _ => media_type_of_url(url),
    };

    let ct_ext = download::extension_from_content_type(content_type);
    let extension = ct_ext
        .clone()
        .or_else(|| download::url_extension(url).map(|ext| download::canonical_extension(&ext)));
    let base = download::filename_hint(url, None);
    let file_name = match &ct_ext {
        Some(ext) => replace_extension(&base, ext),
        None => base,
    };

    DirectContent {
        url: url.to_string(),
        canonical_url: url.to_string(),
        file_name: if file_name.is_empty() || file_name == "_" {
            "download.bin".to_string()
        } else {
            file_name
        },
        extension,
        size,
        media_type,
        cached: false,
        elapsed_ms: 0,
    }
}

/// 用响应后缀替换文件名原有后缀（`x~q75.awebp` + `webp` → `x~q75.webp`）。
fn replace_extension(name: &str, ext: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or(name);
    format!("{stem}.{ext}")
}

/// 把 HEAD/Range 探测结果翻译成人话，回答「为什么解析失败」。
///
/// 只返回状态码与 Content-Type 的**安全子集**，绝不拼接 URL——签名链接里的
/// `x-signature` / `token` 会顺着错误弹窗泄漏出去。
pub fn describe_remote(remote: Option<&RemoteProbe>) -> Option<String> {
    let remote = remote?;
    let content_type = remote
        .content_type
        .as_deref()
        .unwrap_or_default()
        .to_ascii_lowercase();

    let hint = match remote.status {
        Some(401) | Some(403) => "远端拒绝访问，可能需要 Referer 或登录",
        Some(404) | Some(410) => "资源不存在或签名已过期",
        Some(408) | Some(429) => "远端限流或超时，请稍后重试",
        Some(500..=599) => "上游服务暂时不可用",
        _ if content_type.contains("text/html") || content_type.contains("xhtml") => {
            "服务器返回 HTML 页面，可能是防盗链或跳转页"
        }
        _ => return None,
    };
    Some(hint.to_string())
}

/// 给解析错误附上一句远端提示；重复内容不叠加。
pub fn with_remote_hint(message: String, remote: Option<&RemoteProbe>) -> String {
    match describe_remote(remote) {
        Some(hint) if !message.contains(&hint) => format!("{message}；{hint}"),
        _ => message,
    }
}

/// 跑一次解析。失败时返回一句可直接展示给用户的话。
pub async fn run(
    ytdlp: &Path,
    url: &str,
    headers: &[(String, String)],
) -> Result<ProbeInfo, String> {
    let args = probe_args(url, headers);

    let mut command = tokio::process::Command::new(ytdlp);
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

    let output = match tokio::time::timeout(PROBE_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(format!("启动 yt-dlp 失败: {error}")),
        Err(_) => {
            return Err("解析超时（30 秒）：这个地址可能不是媒体页，或站点响应太慢".to_string())
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    if let Some(info) = parse_probe_json(&stdout) {
        return Ok(info);
    }

    Err(describe_failure(&String::from_utf8_lossy(&output.stderr)))
}

/// 优先取 yt-dlp 自己的 `ERROR:` 行，它比我们拼的话准。
fn describe_failure(stderr: &str) -> String {
    stderr
        .lines()
        .find_map(model_runtime::parse_error_line)
        .or_else(|| {
            stderr
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "这个地址解析不出媒体：可能不是视频页，或站点需要登录".to_string())
}

/// `ProbeInfo` → 契约内容。
///
/// `media_type` 在这里一次性定好：前端只按类型展示，不再自己判类型，
/// 否则判型逻辑会在两端各写一份，早晚漂移。
pub fn to_content(info: &ProbeInfo, url: &str, elapsed_ms: u64, cached: bool) -> YtdlpContent {
    let formats: Vec<ProbeFormatDTO> = info
        .formats
        .iter()
        .map(|format| ProbeFormatDTO {
            format_id: format.format_id.clone(),
            // 纯视频轨在这里补上 `+ba`，前端原样透传给下载接口。直播轨不加。
            selector: format.selector_for(info.is_live),
            ext: format.ext.clone(),
            height: format.height,
            fps: format.fps,
            vcodec: format.vcodec.clone(),
            acodec: format.acodec.clone(),
            filesize: format.filesize,
            protocol: format.protocol.clone(),
            label: format.label_for(info.is_live),
            url: format.url.clone(),
            format_note: format.format_note.clone(),
            audio_ext: format.audio_ext.clone(),
            http_headers: if format.http_headers.is_empty() {
                None
            } else {
                Some(format.http_headers.iter().cloned().collect())
            },
        })
        .collect();

    let media_type = classify(info, &formats);
    YtdlpContent {
        url: url.to_string(),
        canonical_url: info.webpage_url.clone().unwrap_or_else(|| url.to_string()),
        title: if info.title.trim().is_empty() {
            url.to_string()
        } else {
            info.title.clone()
        },
        uploader: info.uploader.clone(),
        duration_ms: info.duration_ms,
        thumbnail_url: info.thumbnail_url.clone(),
        provider: provider_of(info.extractor.as_deref()),
        media_type,
        is_playlist: info.is_playlist,
        is_live: info.is_live,
        entry_count: info.entry_count,
        formats,
        cached,
        elapsed_ms,
    }
}

/// 粗分类。顺序有讲究：**图片优先**——同一张图也可能被 yt-dlp 报成一条 video 格式。
fn classify(info: &ProbeInfo, formats: &[ProbeFormatDTO]) -> MediaType {
    if info.ext.as_deref().is_some_and(is_image_ext) {
        return MediaType::Image;
    }

    if !formats.is_empty() {
        // 所有格式都没有画面 → 纯音频（播客 / 音乐直链）。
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
        Some(ext) if AUDIO_EXT.contains(&ext.as_str()) => MediaType::Audio,
        Some(_) => MediaType::Video,
        None if info.is_playlist => MediaType::Playlist,
        None => MediaType::Unknown,
    }
}

/// yt-dlp 的 extractor key → 我们的 provider 值（与 `CollectProvider::as_str` 对齐）。
///
/// 只认已知的两个：`platform_source` 是自由文本，认不出就留空，不要瞎猜。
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

#[cfg(test)]
mod tests {
    use super::*;
    use model_runtime::ProbeFormat;

    fn format(id: &str, height: Option<i64>, vcodec: &str, acodec: &str) -> ProbeFormat {
        ProbeFormat {
            format_id: id.to_string(),
            ext: Some("mp4".to_string()),
            height,
            fps: None,
            vcodec: Some(vcodec.to_string()),
            acodec: Some(acodec.to_string()),
            filesize: None,
            protocol: Some("https".to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn image_suffix_wins_over_everything() {
        assert!(looks_like_image("https://a.com/x/photo.JPG?w=1"));
        assert!(looks_like_image(
            "https://i0.hdslb.com/bfs/archive/cover.jpg@672w_378h_1c.webp"
        ));
        assert!(!looks_like_image("https://a.com/video.mp4"));
        assert!(!looks_like_image("https://a.com/page?id=1.jpg"));
    }

    #[test]
    fn direct_file_ext_routes_to_aria2() {
        assert!(looks_like_direct_file(
            "https://cdn.example.com/a/file.PDF?x=1"
        ));
        assert!(looks_like_direct_file("https://cdn.example.com/v/clip.mp4"));
        assert!(looks_like_direct_file("https://cdn.example.com/pkg.zip"));
        assert!(looks_like_direct_file("https://cdn.example.com/pic/a.jpg"));
        assert!(!looks_like_direct_file(
            "https://www.bilibili.com/video/BV1xx"
        ));
        assert!(!looks_like_direct_file(
            "https://example.com/page?file=a.pdf"
        ));
    }

    #[test]
    fn video_only_formats_get_an_audio_track_appended() {
        let info = ProbeInfo {
            title: "t".to_string(),
            formats: vec![
                format("137", Some(1080), "avc1", "none"),
                format("18", Some(360), "avc1", "mp4a"),
                format("140", None, "none", "mp4a"),
            ],
            ..Default::default()
        };
        let content = to_content(&info, "https://a.com/v", 0, false);
        assert_eq!(content.media_type, MediaType::Video);
        assert_eq!(content.formats[0].selector, "137+ba");
        assert_eq!(content.formats[1].selector, "18");
        assert_eq!(content.formats[2].selector, "140");
    }

    #[test]
    fn audio_only_formats_are_audio() {
        let info = ProbeInfo {
            title: "t".to_string(),
            formats: vec![format("140", None, "none", "mp4a")],
            ..Default::default()
        };
        let content = to_content(&info, "https://a.com/a", 0, false);
        assert_eq!(content.media_type, MediaType::Audio);
        assert_eq!(content.formats[0].label, "仅音频 · mp4");
    }

    #[test]
    fn direct_content_infers_name_and_media_type() {
        let content = direct_content("https://a.com/pic/cover.jpg?x=1", Some(1024), None);
        assert_eq!(content.file_name, "cover.jpg");
        assert_eq!(content.extension.as_deref(), Some("jpg"));
        assert_eq!(content.media_type, MediaType::Image);
        assert_eq!(content.size, Some(1024));
        assert_eq!(content.url, content.canonical_url);
    }

    #[test]
    fn direct_content_prefers_response_content_type() {
        // 字节图床的 `.awebp` 后缀不在白名单，但响应是 image/webp
        let content = direct_content(
            "https://p9-xtjj-sign.byteimg.com/x~tplv-abc:q75.awebp?rk3s=1",
            Some(4096),
            Some("image/webp"),
        );
        assert_eq!(content.extension.as_deref(), Some("webp"));
        assert!(content.file_name.ends_with(".webp"));
        assert_eq!(content.media_type, MediaType::Image);

        // 响应类型覆盖后缀冲突：`.bin` 实际是音频
        let audio = direct_content(
            "https://cdn.example.com/track.bin",
            None,
            Some("audio/mpeg; charset=binary"),
        );
        assert_eq!(audio.extension.as_deref(), Some("mp3"));
        assert_eq!(audio.file_name, "track.mp3");
        assert_eq!(audio.media_type, MediaType::Audio);

        // 无响应类型时退回 URL 后缀
        let fallback = direct_content("https://cdn.example.com/v/clip.mp4", None, None);
        assert_eq!(fallback.extension.as_deref(), Some("mp4"));
        assert_eq!(fallback.media_type, MediaType::Video);
    }

    #[test]
    fn provider_maps_only_known_extractors() {
        assert_eq!(provider_of(Some("BiliBili")).as_deref(), Some("bilibili"));
        assert_eq!(provider_of(Some("Youtube")).as_deref(), Some("youtube"));
        assert_eq!(provider_of(Some("Generic")), None);
    }

    fn remote(status: u16, content_type: &str) -> RemoteProbe {
        RemoteProbe {
            status: Some(status),
            content_type: Some(content_type.to_string()),
            content_length: None,
        }
    }

    #[test]
    fn remote_hint_describes_status_and_html_without_leaking_url() {
        assert_eq!(
            describe_remote(Some(&remote(403, "text/plain"))).as_deref(),
            Some("远端拒绝访问，可能需要 Referer 或登录")
        );
        assert_eq!(
            describe_remote(Some(&remote(404, "text/html"))).as_deref(),
            Some("资源不存在或签名已过期")
        );
        assert_eq!(
            describe_remote(Some(&remote(503, "text/html"))).as_deref(),
            Some("上游服务暂时不可用")
        );
        assert_eq!(
            describe_remote(Some(&remote(200, "text/html; charset=utf-8"))).as_deref(),
            Some("服务器返回 HTML 页面，可能是防盗链或跳转页")
        );
        assert_eq!(describe_remote(Some(&remote(200, "image/webp"))), None);
        assert_eq!(describe_remote(None), None);

        let message = with_remote_hint(
            "yt-dlp 没有可用格式".to_string(),
            Some(&remote(200, "text/html")),
        );
        assert!(message.contains("服务器返回 HTML 页面"));
        assert!(!message.contains("https://"));
    }
}
