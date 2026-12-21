//! 落盘文件名：标题优先，其次 URL basename。

use std::path::Path;

/// 根据可选标题与 URL 生成安全文件名。
pub fn filename_hint(url: &str, title: Option<&str>) -> String {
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

pub fn url_basename(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let name = path.rsplit('/').next().unwrap_or("");
    if name.is_empty() {
        None
    } else {
        // 百分号解码失败就用原串
        Some(decode_percent(name))
    }
}

pub fn url_extension(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
}

pub fn sanitize_filename(raw: &str) -> String {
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

fn decode_percent(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(a), Some(b)) = (from_hex(bytes[i + 1]), from_hex(bytes[i + 2])) {
                out.push((a << 4) | b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// yt-dlp `-o` 模板：下载阶段只用 id。
///
/// 中文 Windows 上 yt-dlp 管道输出默认是 GBK。进度行带中文标题时，服务端按
/// UTF-8 读行会失败并关掉 stdout，随后 yt-dlp 写进度就会报 Errno 22。
/// id 基本是 ASCII，下载完成后再改成过滤后的标题名。
pub const YTDLP_OUTPUT_TEMPLATE: &str = "%(id)s.%(ext)s";

/// 展示用标题最长字符数，避免和 `[id]`、后缀拼完后超过常见路径限制。
const DISPLAY_TITLE_CHARS: usize = 100;

/// 下载完成后的文件名：自定义名优先，否则 `标题 [id].ext`，再否则 `id.ext`。
///
/// 标题会走 [`sanitize_filename`]，Windows 非法字符换成 `_`。
pub fn display_media_filename(
    custom_name: Option<&str>,
    title: Option<&str>,
    media_id: Option<&str>,
    ext: &str,
) -> String {
    let ext = normalize_ext(ext);
    if let Some(custom) = custom_name.map(str::trim).filter(|value| !value.is_empty()) {
        let sanitized = sanitize_filename(custom);
        let stem = Path::new(&sanitized)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|stem| !stem.is_empty() && *stem != "_")
            .unwrap_or(&sanitized);
        return format!("{stem}.{ext}");
    }

    let id = media_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(sanitize_filename)
        .filter(|value| !value.is_empty() && value != "_")
        .unwrap_or_else(|| "video".to_string());

    if let Some(title) = title.map(str::trim).filter(|value| !value.is_empty()) {
        let sanitized = sanitize_filename(title);
        if !sanitized.is_empty() && sanitized != "_" {
            let clipped: String = sanitized.chars().take(DISPLAY_TITLE_CHARS).collect();
            let clipped = clipped.trim().trim_matches('.');
            if !clipped.is_empty() {
                return format!("{clipped} [{id}].{ext}");
            }
        }
    }
    format!("{id}.{ext}")
}

fn normalize_ext(ext: &str) -> String {
    let trimmed = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() {
        "mp4".to_string()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filename_from_url_keeps_extension() {
        let name = filename_hint("https://cdn.example.com/files/a%20b.pdf?x=1", None);
        assert!(name.ends_with(".pdf"), "{name}");
        assert!(!name.contains('?'));
        assert!(name.contains(' '), "{name}");
    }

    #[test]
    fn title_wins_and_gets_ext() {
        let name = filename_hint("https://cdn.example.com/a/x.mp4", Some("我的视频"));
        assert_eq!(name, "我的视频.mp4");
    }

    #[test]
    fn sanitize_replaces_illegal_chars() {
        assert_eq!(sanitize_filename("a/b:c*.txt"), "a_b_c_.txt");
    }

    #[test]
    fn download_template_uses_id_only() {
        assert_eq!(YTDLP_OUTPUT_TEMPLATE, "%(id)s.%(ext)s");
        assert!(!YTDLP_OUTPUT_TEMPLATE.contains("title"));
    }

    #[test]
    fn display_name_prefers_custom_then_sanitized_title() {
        assert_eq!(
            display_media_filename(Some("我的:视频?.mp4"), Some("忽略"), Some("BV1"), "mp4"),
            "我的_视频_.mp4"
        );
        assert_eq!(
            display_media_filename(
                None,
                Some("【末日来临，我从吃丧尸开始成神！】第十二集【AI全民制作人】"),
                Some("BV1i9J96eEv6"),
                "mp4"
            ),
            "【末日来临，我从吃丧尸开始成神！】第十二集【AI全民制作人】 [BV1i9J96eEv6].mp4"
        );
        assert_eq!(
            display_media_filename(None, Some("a/b:c"), Some("BV1"), ".MP4"),
            "a_b_c [BV1].mp4"
        );
        assert_eq!(
            display_media_filename(None, None, Some("BV1"), "m4a"),
            "BV1.m4a"
        );
    }
}
