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
    "jpg", "jpeg", "png", "webp", "awebp", "gif", "bmp", "tiff", "tif", "avif", "heic", "heif",
    "ico", "svg", "tga", "dds", "hdr", "exr", "qoi",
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
    extensions
        .iter()
        .any(|ext| path.ends_with(&format!(".{ext}")) || path.contains(&format!(".{ext}@")))
}

fn is_bilibili_cdn(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("bilivideo.com") || lower.contains("upos-") || lower.contains("mirror.bili")
}

fn is_http_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// 图片地址判定（仅按后缀；服务端探测应优先看响应 Content-Type）。
pub fn looks_like_image(url: &str) -> bool {
    has_ext(&path_of(url), IMAGE_EXT)
}

/// 后缀是否是图片（接受带前导点、大小写混写，并识别 `awebp` 别名）。
pub fn is_image_ext(ext: &str) -> bool {
    let ext = canonical_extension(ext);
    IMAGE_EXT.contains(&ext.as_str())
}

/// 扩展名归一化：去点、小写，并折叠图床别名（如字节图床的 `awebp` → `webp`）。
pub fn canonical_extension(ext: &str) -> String {
    let ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match ext.as_str() {
        "awebp" => "webp".to_string(),
        _ => ext,
    }
}

/// 响应 Content-Type 的粗分类（只看 MIME，不含参数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResponseKind {
    Image,
    Audio,
    Video,
    /// 文档 / 压缩包等可整文件直下的类型。
    Document,
    /// HTML 页面（哪怕 URL 以 `.jpg` 结尾，也应按页面处理）。
    Html,
    /// HLS / DASH 流媒体清单，不能当整文件直下。
    Stream,
    /// 缺失 / `application/octet-stream` 等无法判定的类型：回退到 URL 后缀。
    Unknown,
}

/// 去掉参数并小写：`Image/WebP; charset=utf-8` → `image/webp`。
fn normalize_mime(raw: Option<&str>) -> Option<String> {
    let mime = raw?.split(';').next()?.trim().to_ascii_lowercase();
    (!mime.is_empty()).then_some(mime)
}

fn ext_from_mime(mime: &str) -> Option<String> {
    let mapped = match mime {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/svg+xml" => "svg",
        "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
        "image/tiff" => "tiff",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => "m4a",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/flac" | "audio/x-flac" => "flac",
        "audio/x-aiff" => "aiff",
        "audio/x-ms-wma" => "wma",
        "video/x-matroska" => "mkv",
        "video/quicktime" => "mov",
        "video/x-msvideo" => "avi",
        "video/x-flv" => "flv",
        "video/3gpp" => "3gp",
        "video/ogg" => "ogv",
        "video/mp2t" => "ts",
        "video/x-ms-wmv" => "wmv",
        "application/pdf" => "pdf",
        "application/zip" | "application/x-zip-compressed" => "zip",
        "application/vnd.rar" | "application/x-rar-compressed" => "rar",
        "application/x-7z-compressed" => "7z",
        "application/x-tar" => "tar",
        "application/gzip" | "application/x-gzip" => "gz",
        "application/x-bzip2" => "bz2",
        "application/x-xz" => "xz",
        "application/epub+zip" => "epub",
        "application/vnd.android.package-archive" => "apk",
        "application/x-msdownload" | "application/x-msdos-program" => "exe",
        "application/x-apple-diskimage" => "dmg",
        "application/x-iso9660-image" => "iso",
        "application/vnd.debian.binary-package" => "deb",
        "application/x-rpm" => "rpm",
        _ => "",
    };
    if !mapped.is_empty() {
        return Some(mapped.to_string());
    }

    // 通用回退：image/* audio/* video/* 取子类型（去掉 `x-` / `vnd.` 前缀）。
    let (top, sub) = mime.split_once('/')?;
    if !matches!(top, "image" | "audio" | "video") {
        return None;
    }
    let cleaned: String = sub
        .trim_start_matches("x-")
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect();
    (!cleaned.is_empty() && cleaned.len() <= 16).then_some(cleaned)
}

/// 响应 Content-Type 推出的文件后缀；无法判定时返回 `None`。
pub fn extension_from_content_type(raw: Option<&str>) -> Option<String> {
    ext_from_mime(&normalize_mime(raw)?)
}

/// 按响应 Content-Type 判型（服务端应优先用它，URL 后缀只做兜底）。
pub fn classify_content_type(raw: Option<&str>) -> ResponseKind {
    let Some(mime) = normalize_mime(raw) else {
        return ResponseKind::Unknown;
    };
    if mime == "text/html" || mime == "application/xhtml+xml" {
        return ResponseKind::Html;
    }
    if matches!(
        mime.as_str(),
        "application/vnd.apple.mpegurl"
            | "application/x-mpegurl"
            | "audio/mpegurl"
            | "audio/x-mpegurl"
            | "application/dash+xml"
    ) {
        return ResponseKind::Stream;
    }
    if mime.starts_with("image/") {
        return ResponseKind::Image;
    }
    if mime.starts_with("audio/") {
        return ResponseKind::Audio;
    }
    if mime.starts_with("video/") {
        return ResponseKind::Video;
    }
    if ext_from_mime(&mime).is_some() {
        return ResponseKind::Document;
    }
    // octet-stream / json / javascript / 未知类型：不猜，回退 URL 后缀
    ResponseKind::Unknown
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

/// 剥掉签名 / 过期参数后的稳定 URL 键，用于任务级去重。
///
/// 字节图床这类 CDN 每次生成的 `x-expires` / `x-signature` / `rk3s` 都不同，
/// 直接按 URL 去重等于没去重；这里只保留真正影响资源身份的部分。
pub fn stable_url_key(url: &str) -> String {
    let raw = url.trim().split('#').next().unwrap_or("").trim();
    if !is_http_url(raw) {
        return raw.to_string();
    }
    let (base, query) = raw.split_once('?').unwrap_or((raw, ""));
    let lower = base.to_ascii_lowercase();
    // 站点页只认规范地址：query 基本是追踪 / 分享参数，不参与身份。
    if lower.contains("bilibili.com/video/")
        || lower.contains("youtube.com/watch")
        || lower.contains("youtu.be/")
    {
        return base.to_string();
    }
    if query.is_empty() {
        return base.to_string();
    }
    let kept: Vec<&str> = query
        .split('&')
        .filter(|pair| {
            let name = pair
                .split('=')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            !name.starts_with("x-amz-")
                && !matches!(
                    name.as_str(),
                    "x-expires"
                        | "x-signature"
                        | "rk3s"
                        | "sign"
                        | "signature"
                        | "sig"
                        | "token"
                        | "expires"
                        | "expire"
                        | "auth"
                        | "key"
                        | "st"
                        | "se"
                        | "e"
                )
        })
        .collect();
    if kept.is_empty() {
        base.to_string()
    } else {
        format!("{base}?{}", kept.join("&"))
    }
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
        assert!(looks_like_direct_file(
            "https://cdn.example.com/a/file.PDF?x=1"
        ));
        assert!(!looks_like_direct_file(
            "https://www.bilibili.com/video/BV1xx"
        ));
        assert!(looks_like_image("https://a.com/pic/cover.jpg@672w"));
    }

    #[test]
    fn byteimg_awebp_is_an_image() {
        assert!(looks_like_image(
            "https://p9-xtjj-sign.byteimg.com/x~tplv-abc:q75.awebp?rk3s=1"
        ));
        assert!(looks_like_direct_file(
            "https://p9-xtjj-sign.byteimg.com/x~tplv-abc:q75.awebp"
        ));
        assert!(is_image_ext(".AWEBP"));
        assert_eq!(canonical_extension("awebp"), "webp");
    }

    #[test]
    fn content_type_wins_over_extension() {
        assert_eq!(
            classify_content_type(Some("image/webp; charset=utf-8")),
            ResponseKind::Image
        );
        assert_eq!(
            classify_content_type(Some("image/jpeg")),
            ResponseKind::Image
        );
        assert_eq!(
            classify_content_type(Some("audio/mpeg")),
            ResponseKind::Audio
        );
        assert_eq!(
            classify_content_type(Some("video/mp4")),
            ResponseKind::Video
        );
        // 防盗链 HTML 页面即使 URL 以 .jpg 结尾也应走页面解析
        assert_eq!(
            classify_content_type(Some("text/html; charset=utf-8")),
            ResponseKind::Html
        );
        assert_eq!(
            classify_content_type(Some("application/xhtml+xml")),
            ResponseKind::Html
        );
        assert_eq!(
            classify_content_type(Some("application/vnd.apple.mpegurl")),
            ResponseKind::Stream
        );
        assert_eq!(
            classify_content_type(Some("application/pdf")),
            ResponseKind::Document
        );
        assert_eq!(
            classify_content_type(Some("application/octet-stream")),
            ResponseKind::Unknown
        );
        assert_eq!(classify_content_type(None), ResponseKind::Unknown);
        assert_eq!(classify_content_type(Some("  ")), ResponseKind::Unknown);
    }

    #[test]
    fn content_type_extension_mapping() {
        assert_eq!(
            extension_from_content_type(Some("image/webp")).as_deref(),
            Some("webp")
        );
        assert_eq!(
            extension_from_content_type(Some("image/jpeg")).as_deref(),
            Some("jpg")
        );
        assert_eq!(
            extension_from_content_type(Some("image/svg+xml")).as_deref(),
            Some("svg")
        );
        assert_eq!(
            extension_from_content_type(Some("image/apng")).as_deref(),
            Some("apng")
        );
        assert_eq!(
            extension_from_content_type(Some("video/x-matroska")).as_deref(),
            Some("mkv")
        );
        assert_eq!(
            extension_from_content_type(Some("application/pdf")).as_deref(),
            Some("pdf")
        );
        assert_eq!(
            extension_from_content_type(Some("application/octet-stream")),
            None
        );
        assert_eq!(extension_from_content_type(Some("text/html")), None);
        assert_eq!(extension_from_content_type(None), None);
    }

    #[test]
    fn stable_url_key_strips_cdn_signatures() {
        let signed = "https://p9-xtjj-sign.byteimg.com/tos/abc.awebp?rk3s=f64&x-expires=179&x-signature=xyz%3D";
        let again = "https://p9-xtjj-sign.byteimg.com/tos/abc.awebp?rk3s=aaa&x-expires=180&x-signature=zzz%3D";
        assert_eq!(stable_url_key(signed), stable_url_key(again));
        assert_eq!(
            stable_url_key(signed),
            "https://p9-xtjj-sign.byteimg.com/tos/abc.awebp"
        );
        // 影响资源内容的参数保留，签名参数剥掉
        assert_eq!(
            stable_url_key("https://a.com/p?w=100&sign=1"),
            "https://a.com/p?w=100"
        );
        // 站点页去 query
        assert_eq!(
            stable_url_key("https://www.bilibili.com/video/BV1xx?spm_id_from=1"),
            "https://www.bilibili.com/video/BV1xx"
        );
        assert_eq!(stable_url_key("  not a url  "), "not a url");
    }
}
