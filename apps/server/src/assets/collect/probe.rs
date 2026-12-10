//! 链接解析：把用户粘贴的地址交给 yt-dlp 探测可用格式（迭代 23 / D-079）。
//!
//! 为什么不自己写站点解析：yt-dlp 上游有几千个 extractor，站点改版跟着升级即可；
//! 扩展里内置提取器（参考插件 anycdm 的做法）维护成本极高，站点一改版就全废。
//!
//! 分层：`run` 只负责跑进程拿 JSON，`to_dto` 负责把 `ProbeInfo` 翻成契约结构。
//! 判型与选择器拼接都在纯函数里，便于单测；进程调用只有 `run` 一处。

use std::{path::Path, time::Duration};

use hdm_api_contract::{ProbeFormatDTO, ProbeKind, ProbeResultDTO, ProbeRoute};
use model_runtime::{parse_probe_json, probe_args, ProbeInfo};

/// 解析是同步阻塞用户的：B 站单视频约 1s，慢站十几秒。30s 兜住，再长就该报错。
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// 能直接走图片导入的后缀。命中就不跑 yt-dlp——它对图床经常直接失败，还慢。
const IMAGE_EXT: [&str; 8] = ["jpg", "jpeg", "png", "webp", "gif", "bmp", "tiff", "tif"];

/// 音频后缀：`formats` 为空时靠它判「纯音频直链」。
const AUDIO_EXT: [&str; 6] = ["mp3", "m4a", "aac", "flac", "wav", "opus"];

/// 通用直链后缀（迭代 30）：命中则走 aria2，不再问 yt-dlp。
const DIRECT_FILE_EXT: [&str; 49] = [
    // 图片
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "tiff", "tif", "avif", "heic",
    // 音视频
    "mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "ts", "m4s",
    "mp3", "m4a", "aac", "flac", "wav", "opus", "ogg",
    // 文档 / 压缩包 / 其它二进制
    "pdf", "zip", "rar", "7z", "gz", "tgz", "tar", "bz2", "xz",
    "doc", "docx", "xls", "xlsx", "ppt", "pptx", "epub", "mobi",
    "exe", "dmg", "iso", "apk", "deb", "rpm",
];

fn has_ext(path: &str, extensions: &[&str]) -> bool {
    extensions.iter().any(|ext| {
        // B 站图床把裁剪参数写在扩展名后面：`cover.jpg@672w_378h_1c`。
        path.ends_with(&format!(".{ext}")) || path.contains(&format!(".{ext}@"))
    })
}

fn path_of(url: &str) -> String {
    url.split(['?', '#'])
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase()
}

/// 图片地址判定。命中直接给 `route=import`，前端走同步导入。
pub fn looks_like_image(url: &str) -> bool {
    has_ext(&path_of(url), &IMAGE_EXT)
}

/// 通用文件直链判定（迭代 30）。命中走 aria2，不跑 yt-dlp。
pub fn looks_like_direct_file(url: &str) -> bool {
    has_ext(&path_of(url), &DIRECT_FILE_EXT)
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

/// 图片直链的最小结果：没有格式列表，前端只显示标题与「导入」按钮。
pub fn image_dto(url: &str, elapsed_ms: u64) -> ProbeResultDTO {
    let name = url
        .split(['?', '#'])
        .next()
        .and_then(|path| path.rsplit('/').next())
        .filter(|segment| !segment.is_empty())
        .unwrap_or(url);
    ProbeResultDTO {
        kind: ProbeKind::Image,
        route: ProbeRoute::Import,
        url: url.to_string(),
        canonical_url: url.to_string(),
        title: name.to_string(),
        uploader: None,
        duration_ms: None,
        thumbnail_url: Some(url.to_string()),
        provider: None,
        is_playlist: false,
        entry_count: 0,
        formats: Vec::new(),
        cached: false,
        elapsed_ms,
    }
}

/// `ProbeInfo` → 契约 DTO。
///
/// `kind` / `route` 在这里一次性定好：前端只按 `route` 选通道，不再自己判类型，
/// 否则判型逻辑会在两端各写一份，早晚漂移。
pub fn to_dto(info: ProbeInfo, url: &str, elapsed_ms: u64, cached: bool) -> ProbeResultDTO {
    let formats: Vec<ProbeFormatDTO> = info
        .formats
        .iter()
        .map(|format| ProbeFormatDTO {
            format_id: format.format_id.clone(),
            // 纯视频轨在这里补上 `+ba`，前端原样透传给下载接口。
            selector: format.selector(),
            ext: format.ext.clone(),
            height: format.height,
            fps: format.fps,
            vcodec: format.vcodec.clone(),
            acodec: format.acodec.clone(),
            filesize: format.filesize,
            protocol: format.protocol.clone(),
            label: format.label(),
        })
        .collect();

    let kind = classify(&info, &formats);
    let route = if kind == ProbeKind::Image {
        ProbeRoute::Import
    } else {
        ProbeRoute::Collect
    };

    ProbeResultDTO {
        kind,
        route,
        url: url.to_string(),
        canonical_url: info.webpage_url.clone().unwrap_or_else(|| url.to_string()),
        title: if info.title.trim().is_empty() {
            url.to_string()
        } else {
            info.title
        },
        uploader: info.uploader,
        duration_ms: info.duration_ms,
        thumbnail_url: info.thumbnail_url,
        provider: provider_of(info.extractor.as_deref()),
        is_playlist: info.is_playlist,
        entry_count: info.entry_count,
        formats,
        cached,
        elapsed_ms,
    }
}

/// 粗分类。顺序有讲究：**图片优先**——同一张图也可能被 yt-dlp 报成一条 video 格式。
fn classify(info: &ProbeInfo, formats: &[ProbeFormatDTO]) -> ProbeKind {
    if info.ext.as_deref().is_some_and(|ext| {
        let ext = ext.to_ascii_lowercase();
        IMAGE_EXT.contains(&ext.as_str())
    }) {
        return ProbeKind::Image;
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
            ProbeKind::Audio
        } else {
            ProbeKind::Video
        };
    }

    match info.ext.as_deref().map(str::to_ascii_lowercase) {
        Some(ext) if AUDIO_EXT.contains(&ext.as_str()) => ProbeKind::Audio,
        Some(_) => ProbeKind::Video,
        None => ProbeKind::Unknown,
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
        assert!(looks_like_direct_file("https://cdn.example.com/a/file.PDF?x=1"));
        assert!(looks_like_direct_file("https://cdn.example.com/v/clip.mp4"));
        assert!(looks_like_direct_file("https://cdn.example.com/pkg.zip"));
        assert!(!looks_like_direct_file("https://www.bilibili.com/video/BV1xx"));
        assert!(!looks_like_direct_file("https://example.com/page?file=a.pdf"));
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
        let dto = to_dto(info, "https://a.com/v", 0, false);
        assert_eq!(dto.kind, ProbeKind::Video);
        assert_eq!(dto.route, ProbeRoute::Collect);
        assert_eq!(dto.formats[0].selector, "137+ba");
        assert_eq!(dto.formats[1].selector, "18");
        assert_eq!(dto.formats[2].selector, "140");
    }

    #[test]
    fn audio_only_formats_are_audio() {
        let info = ProbeInfo {
            title: "t".to_string(),
            formats: vec![format("140", None, "none", "mp4a")],
            ..Default::default()
        };
        let dto = to_dto(info, "https://a.com/a", 0, false);
        assert_eq!(dto.kind, ProbeKind::Audio);
        assert_eq!(dto.formats[0].label, "仅音频 · mp4");
    }

    #[test]
    fn image_dto_routes_to_import() {
        let dto = image_dto("https://a.com/pic/cover.jpg?x=1", 0);
        assert_eq!(dto.kind, ProbeKind::Image);
        assert_eq!(dto.route, ProbeRoute::Import);
        assert_eq!(dto.title, "cover.jpg");
    }

    #[test]
    fn provider_maps_only_known_extractors() {
        assert_eq!(provider_of(Some("BiliBili")).as_deref(), Some("bilibili"));
        assert_eq!(provider_of(Some("Youtube")).as_deref(), Some("youtube"));
        assert_eq!(provider_of(Some("Generic")), None);
    }
}
