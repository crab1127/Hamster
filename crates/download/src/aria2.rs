//! aria2-next CLI 参数构建（纯函数，不 spawn）。

use std::path::{Path, PathBuf};

use crate::ytdlp::{BILIBILI_REFERER, BROWSER_USER_AGENT};

/// 直链 / 种子 / 磁力 模式（种子磁力本期参数占位）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Aria2Mode {
    Direct,
    /// 预留：`--enable-dht` 等稍后再补。
    Torrent,
    /// 预留。
    Magnet,
}

#[derive(Debug, Clone)]
pub struct Aria2Request<'a> {
    pub dir: &'a Path,
    pub out_name: &'a str,
    pub url: &'a str,
    pub referer: Option<&'a str>,
    pub mode: Aria2Mode,
}

impl Default for Aria2Mode {
    fn default() -> Self {
        Self::Direct
    }
}

/// 拼 aria2-next 参数。带 Referer / UA；B 站 CDN 无 Referer 时自动补。
pub fn build_args(req: &Aria2Request<'_>) -> Vec<String> {
    let dir = strip_unc_prefix(req.dir);
    let mut args = vec![
        format!("--dir={}", dir.display()),
        format!("--out={}", req.out_name),
        "--continue=true".to_string(),
        "--max-connection-per-server=8".to_string(),
        "--split=8".to_string(),
        "--min-split-size=1M".to_string(),
        "--file-allocation=none".to_string(),
        "--retry-wait=2".to_string(),
        "--max-tries=5".to_string(),
        "--console-log-level=error".to_string(),
        "--summary-interval=0".to_string(),
        format!("--user-agent={BROWSER_USER_AGENT}"),
    ];

    let referer = req.referer.filter(|r| !r.trim().is_empty()).or_else(|| {
        if needs_bilibili_referer(req.url) {
            Some(BILIBILI_REFERER)
        } else {
            None
        }
    });
    if let Some(referer) = referer {
        args.push(format!("--header=Referer: {referer}"));
    }

    match req.mode {
        Aria2Mode::Direct => {}
        // 预留：真正开种子时再补 DHT / listen-port / seed-time 等。
        Aria2Mode::Torrent | Aria2Mode::Magnet => {
            args.push("--seed-time=0".to_string());
        }
    }

    args.push(req.url.to_string());
    args
}

pub fn strip_unc_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

fn needs_bilibili_referer(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("bilivideo.com")
        || lower.contains("bilibili.com")
        || lower.contains("upos-")
        || lower.contains("mirror.bili")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_unc_prefix_on_windows_paths() {
        let path = PathBuf::from(r"\\?\D:\data\downloads\task");
        assert_eq!(
            strip_unc_prefix(&path),
            PathBuf::from(r"D:\data\downloads\task")
        );
    }

    #[test]
    fn adds_referer_header() {
        let dir = Path::new("/tmp/dl");
        let args = build_args(&Aria2Request {
            dir,
            out_name: "a.mp4",
            url: "https://cdn.example.com/a.mp4",
            referer: Some("https://example.com/page"),
            mode: Aria2Mode::Direct,
        });
        assert!(args
            .iter()
            .any(|a| a == "--header=Referer: https://example.com/page"));
    }

    #[test]
    fn bili_cdn_gets_default_referer() {
        let args = build_args(&Aria2Request {
            dir: Path::new("/tmp"),
            out_name: "x.mp4",
            url: "https://upos-sz.bilivideo.com/foo/bar.mp4",
            referer: None,
            mode: Aria2Mode::Direct,
        });
        assert!(args
            .iter()
            .any(|a| a.starts_with("--header=Referer: https://www.bilibili.com")));
    }
}
