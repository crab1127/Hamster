//! 下载源：官方 vs 国内镜像。

use serde::{Deserialize, Serialize};

/// 用户选择的下载源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DownloadSourceKind {
    #[default]
    Official,
    Domestic,
}

impl DownloadSourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Domestic => "domestic",
        }
    }
}

/// 解析偏好里的源字符串。
pub fn parse_source_kind(raw: &str) -> Option<DownloadSourceKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "official" => Some(DownloadSourceKind::Official),
        "domestic" => Some(DownloadSourceKind::Domestic),
        _ => None,
    }
}

/// 默认国内镜像基址（可被 preferences 覆盖）。
/// 真实权重 URL 在 catalog 中；测试可用自定义基址。
pub const DEFAULT_DOMESTIC_BASE: &str = "https://hf-mirror.com";

/// 把官方 URL 映射到国内镜像。
///
/// - 若 official 已是完整 URL：把 `huggingface.co` / `hf.co` 替换为 domestic base 的 host 规则；
///   更稳妥做法：catalog 同时给 `domestic_url`，本函数作 fallback。
pub fn resolve_url(
    official_url: &str,
    domestic_url: Option<&str>,
    kind: DownloadSourceKind,
    domestic_base: &str,
) -> String {
    match kind {
        DownloadSourceKind::Official => official_url.to_string(),
        DownloadSourceKind::Domestic => {
            if let Some(url) = domestic_url.filter(|u| !u.is_empty()) {
                return url.to_string();
            }
            rewrite_hf_mirror(official_url, domestic_base)
        }
    }
}

fn rewrite_hf_mirror(official_url: &str, domestic_base: &str) -> String {
    let base = domestic_base.trim_end_matches('/');
    for host in [
        "https://huggingface.co",
        "http://huggingface.co",
        "https://hf.co",
        "http://hf.co",
    ] {
        if let Some(rest) = official_url.strip_prefix(host) {
            return format!("{base}{rest}");
        }
    }
    // 非 HF：退回官方，避免拼出坏链。
    official_url.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domestic_prefers_explicit_url() {
        let url = resolve_url(
            "https://huggingface.co/a/b",
            Some("https://mirror.example/a/b"),
            DownloadSourceKind::Domestic,
            DEFAULT_DOMESTIC_BASE,
        );
        assert_eq!(url, "https://mirror.example/a/b");
    }

    #[test]
    fn domestic_rewrites_hf() {
        let url = resolve_url(
            "https://huggingface.co/org/model/resolve/main/x.bin",
            None,
            DownloadSourceKind::Domestic,
            "https://hf-mirror.com",
        );
        assert_eq!(url, "https://hf-mirror.com/org/model/resolve/main/x.bin");
    }
}
