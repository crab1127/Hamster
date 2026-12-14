//! URL / 输入分类：直链、流、页面、种子、磁力。

/// 输入资源的粗分类（与下载引擎选择解耦）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceKind {
    /// 图片直链 → HTTP import。
    Image,
    /// 音视频 / 通用文件整文件直链 → HTTP 或 aria2。
    DirectFile,
    /// HLS / DASH 分片 / 播放列表 → 不直下，应走页面解析。
    Stream,
    /// 站点页面（需 yt-dlp / gallery-dl）。
    Page,
    /// `.torrent` 文件 URL（预留）。
    Torrent,
    /// `magnet:?` 链接（预留）。
    Magnet,
    /// 非 URL 纯文本。
    Text,
}

const IMAGE_EXT: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "tiff", "tif", "avif", "heic", "heif", "ico",
    "svg", "tga", "dds", "hdr", "exr", "qoi",
];

const AUDIO_EXT: &[&str] = &[
    "mp3", "m4a", "aac", "flac", "wav", "opus", "ogg", "wma", "aiff", "aif", "ac3", "weba", "oga",
    "mid", "midi",
];

const VIDEO_FILE_EXT: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "3gp", "ogv", "asf", "m2ts", "mts", "vob",
    "f4v", "wmv", "mpg", "mpeg",
];

/// 通用直链（文档 / 压缩包等），与音视频整文件一样可走 HTTP/aria2。
const OTHER_DIRECT_EXT: &[&str] = &[
    "pdf", "zip", "rar", "7z", "gz", "tgz", "tar", "bz2", "xz", "doc", "docx", "xls", "xlsx",
    "ppt", "pptx", "epub", "mobi", "exe", "dmg", "iso", "apk", "deb", "rpm",
];

/// 流媒体 / 分片：不可当完整文件直下。
const STREAM_EXT: &[&str] = &["m3u8", "mpd", "m4s", "ts"];

fn path_of(url: &str) -> String {
    url.split(['?', '#'])
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase()
}

fn has_ext(path: &str, extensions: &[&str]) -> bool {
    extensions.iter().any(|ext| {
        path.ends_with(&format!(".{ext}")) || path.contains(&format!(".{ext}@"))
    })
}

fn is_bilibili_cdn(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("bilivideo.com")
        || lower.contains("upos-")
        || lower.contains("mirror.bili")
}

fn is_http_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// 图片地址判定（可走 import）。
pub fn looks_like_image(url: &str) -> bool {
    has_ext(&path_of(url), IMAGE_EXT)
}

/// 整文件直链（非流）：音视频文件 + 通用附件 + 图片。
pub fn looks_like_direct_file(url: &str) -> bool {
    let path = path_of(url);
    has_ext(&path, VIDEO_FILE_EXT)
        || has_ext(&path, AUDIO_EXT)
        || has_ext(&path, IMAGE_EXT)
        || has_ext(&path, OTHER_DIRECT_EXT)
}

/// HLS / 分片 / 部分 CDN 切片流。
pub fn looks_like_stream(url: &str) -> bool {
    let path = path_of(url);
    if has_ext(&path, STREAM_EXT) {
        return true;
    }
    // B 站 CDN 无清晰扩展名时多为切片；带整文件扩展名的除外。
    if is_bilibili_cdn(url) && !has_ext(&path, VIDEO_FILE_EXT) && !has_ext(&path, AUDIO_EXT) {
        return true;
    }
    false
}

pub fn looks_like_magnet(raw: &str) -> bool {
    raw.trim().to_ascii_lowercase().starts_with("magnet:?")
}

pub fn looks_like_torrent(url: &str) -> bool {
    has_ext(&path_of(url), &["torrent"])
}

/// 综合分类。`hint` 来自嗅探（`img` / `video` / `audio` / `text`）。
pub fn classify(raw: &str, hint: Option<&str>) -> SourceKind {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return SourceKind::Text;
    }

    let hint = hint.map(|h| h.trim().to_ascii_lowercase());
    if matches!(hint.as_deref(), Some("text")) {
        return SourceKind::Text;
    }

    if looks_like_magnet(trimmed) {
        return SourceKind::Magnet;
    }

    if !is_http_url(trimmed) && !looks_like_torrent(trimmed) {
        return SourceKind::Text;
    }

    if looks_like_torrent(trimmed) {
        return SourceKind::Torrent;
    }
    if looks_like_stream(trimmed) {
        return SourceKind::Stream;
    }
    if looks_like_image(trimmed) || matches!(hint.as_deref(), Some("img" | "image")) {
        return SourceKind::Image;
    }
    if looks_like_direct_file(trimmed) {
        return SourceKind::DirectFile;
    }
    // 嗅探明确标了音视频、且不是流 → 当直链试下
    if matches!(hint.as_deref(), Some("video" | "audio")) {
        if is_bilibili_cdn(trimmed) {
            return SourceKind::Stream;
        }
        return SourceKind::DirectFile;
    }
    SourceKind::Page
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn images_and_files() {
        assert_eq!(
            classify("https://cdn.example.com/a/cover.jpg?x=1", None),
            SourceKind::Image
        );
        assert_eq!(
            classify("https://cdn.example.com/v/clip.mp4", None),
            SourceKind::DirectFile
        );
        assert_eq!(
            classify("https://cdn.example.com/pkg.zip", None),
            SourceKind::DirectFile
        );
    }

    #[test]
    fn streams_not_direct() {
        assert_eq!(
            classify("https://cdn.example.com/live/index.m3u8", Some("video")),
            SourceKind::Stream
        );
        assert_eq!(
            classify(
                "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/xx/ODL.abc123",
                Some("video")
            ),
            SourceKind::Stream
        );
        assert_eq!(
            classify(
                "https://upos-sz-mirrorcos.bilivideo.com/foo/bar.mp4?deadline=1",
                Some("video")
            ),
            SourceKind::DirectFile
        );
    }

    #[test]
    fn page_and_magnet() {
        assert_eq!(
            classify("https://www.bilibili.com/video/BV1xx", None),
            SourceKind::Page
        );
        assert_eq!(
            classify("magnet:?xt=urn:btih:abc", None),
            SourceKind::Magnet
        );
        assert_eq!(
            classify("https://example.com/a.torrent", None),
            SourceKind::Torrent
        );
        assert_eq!(classify("一段纯文字备注", Some("text")), SourceKind::Text);
        assert_eq!(classify("一段纯文字备注", None), SourceKind::Text);
    }

    #[test]
    fn legacy_helpers() {
        assert!(looks_like_direct_file("https://cdn.example.com/a/file.PDF?x=1"));
        assert!(!looks_like_direct_file("https://www.bilibili.com/video/BV1xx"));
        assert!(looks_like_image("https://a.com/pic/cover.jpg@672w"));
    }
}
