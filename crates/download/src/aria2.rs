//! aria2-next CLI 参数构建（纯函数，不 spawn）。

use std::path::{Path, PathBuf};

use crate::ytdlp::{BILIBILI_REFERER, BROWSER_USER_AGENT};

/// 直链 / 种子 / 磁力 模式（磁力本期只预留参数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Aria2Mode {
    Direct,
    /// 本地 `.torrent` 文件（`url` 传种子文件路径）。
    Torrent,
    /// 预留：magnet 链接。
    Magnet,
}

#[derive(Debug, Clone)]
pub struct Aria2Request<'a> {
    pub dir: &'a Path,
    /// 直链输出文件名；种子 / 磁力模式不使用。
    pub out_name: &'a str,
    /// 直链 URL / 种子文件路径 / magnet 链接。
    pub url: &'a str,
    pub referer: Option<&'a str>,
    pub mode: Aria2Mode,
    /// 种子里要下载的文件序号（1 起，对应 `--select-file`）；空 = 全部。
    pub select_files: &'a [u32],
}

impl Default for Aria2Mode {
    fn default() -> Self {
        Self::Direct
    }
}

/// 拼 aria2-next 参数。
///
/// - 直链：带 Referer / UA；B 站 CDN 无 Referer 时自动补。
/// - 种子：只下不传（`--seed-time=0`），按 `select_files` 生成 `--select-file`。
pub fn build_args(req: &Aria2Request<'_>) -> Vec<String> {
    let dir = strip_unc_prefix(req.dir);
    let mut args = vec![
        format!("--dir={}", dir.display()),
        "--file-allocation=none".to_string(),
        "--console-log-level=error".to_string(),
        "--summary-interval=0".to_string(),
    ];

    match req.mode {
        Aria2Mode::Direct => {
            args.push(format!("--out={}", req.out_name));
            args.push("--continue=true".to_string());
            args.push("--max-connection-per-server=8".to_string());
            args.push("--split=8".to_string());
            args.push("--min-split-size=1M".to_string());
            args.push("--retry-wait=2".to_string());
            args.push("--max-tries=5".to_string());
            args.push(format!("--user-agent={BROWSER_USER_AGENT}"));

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
        }
        Aria2Mode::Torrent => {
            args.push("--seed-time=0".to_string());
            if !req.select_files.is_empty() {
                let list = req
                    .select_files
                    .iter()
                    .map(|index| index.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                args.push(format!("--select-file={list}"));
            }
        }
        Aria2Mode::Magnet => {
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
            select_files: &[],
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
            select_files: &[],
        });
        assert!(args
            .iter()
            .any(|a| a.starts_with("--header=Referer: https://www.bilibili.com")));
    }

    #[test]
    fn torrent_mode_selects_files_and_skips_direct_only_args() {
        let args = build_args(&Aria2Request {
            dir: Path::new("/tmp/dl"),
            out_name: "ignored",
            url: "/tmp/dl/source.torrent",
            referer: None,
            mode: Aria2Mode::Torrent,
            select_files: &[1, 3],
        });
        assert!(args.iter().any(|a| a == "--seed-time=0"));
        assert!(args.iter().any(|a| a == "--select-file=1,3"));
        assert!(args.iter().all(|a| !a.starts_with("--out=")));
        assert!(args.iter().all(|a| !a.starts_with("--split=")));
        assert_eq!(args.last().unwrap(), "/tmp/dl/source.torrent");
    }

    #[test]
    fn torrent_mode_without_selection_downloads_everything() {
        let args = build_args(&Aria2Request {
            dir: Path::new("/tmp/dl"),
            out_name: "ignored",
            url: "/tmp/dl/source.torrent",
            referer: None,
            mode: Aria2Mode::Torrent,
            select_files: &[],
        });
        assert!(args.iter().all(|a| !a.starts_with("--select-file")));
    }
}
