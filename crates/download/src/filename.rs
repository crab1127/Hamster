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

/// yt-dlp `-o` 模板：标题优先（字符数截断），id 兜底；配合 `--windows-filenames`。
/// 不用 `:` 等 Windows 非法字符；空格改 `_`，避免部分路径 API 抽风。
pub const YTDLP_OUTPUT_TEMPLATE: &str = "%(title).100S [%(id)s].%(ext)s";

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
}
