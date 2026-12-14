//! 按资源类型、体积、工具可用性选择下载引擎。

use crate::classify::SourceKind;
use crate::config::DownloadConfig;

/// 选定的下载引擎。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    /// 同步 HTTP（小文件 / 无 aria2 / 图片 import 通道）。
    Http,
    /// aria2 直链。
    Aria2,
    /// yt-dlp 页面解析下载。
    YtDlp,
    /// gallery-dl 图集。
    GalleryDl,
    /// 预留：aria2 下种子。
    Aria2Torrent,
    /// 预留：aria2 下磁力。
    Aria2Magnet,
}

impl Engine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Aria2 => "aria2",
            Self::YtDlp => "ytdlp",
            Self::GalleryDl => "gallerydl",
            Self::Aria2Torrent => "aria2",
            Self::Aria2Magnet => "aria2",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChooseError {
    /// HLS / 分片不可直下。
    StreamNeedsPageProbe,
    /// 种子功能未开。
    TorrentDisabled,
    /// 磁力功能未开。
    MagnetDisabled,
    /// 纯文本不应走下载引擎。
    TextNotDownloadable,
}

impl std::fmt::Display for ChooseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::StreamNeedsPageProbe => {
                write!(f, "这是流媒体分片，请用页面链接在「解析」里下载")
            }
            Self::TorrentDisabled => write!(f, "种子下载尚未开启"),
            Self::MagnetDisabled => write!(f, "磁力链接下载尚未开启"),
            Self::TextNotDownloadable => write!(f, "文本请走摘录入库，不是下载任务"),
        }
    }
}

impl std::error::Error for ChooseError {}

/// 选择引擎。
///
/// - `content_length`：HEAD 得到的体积；`None` 表示未知。
/// - `aria2_ready`：本机是否已安装可用的 aria2。
/// - 图片一律 `Http`（调用方走 import）。
/// - 直链：&lt; 阈值或无 aria2 → Http；否则 Aria2。
/// - 体积未知：有 aria2 → Aria2，否则 Http。
pub fn choose_engine(
    kind: SourceKind,
    content_length: Option<u64>,
    aria2_ready: bool,
    config: &DownloadConfig,
) -> Result<Engine, ChooseError> {
    match kind {
        SourceKind::Text => Err(ChooseError::TextNotDownloadable),
        SourceKind::Stream => Err(ChooseError::StreamNeedsPageProbe),
        SourceKind::Torrent => {
            if config.enable_torrent {
                Ok(Engine::Aria2Torrent)
            } else {
                Err(ChooseError::TorrentDisabled)
            }
        }
        SourceKind::Magnet => {
            if config.enable_magnet {
                Ok(Engine::Aria2Magnet)
            } else {
                Err(ChooseError::MagnetDisabled)
            }
        }
        SourceKind::Page => Ok(Engine::YtDlp),
        SourceKind::Image => Ok(Engine::Http),
        SourceKind::DirectFile => Ok(choose_direct(content_length, aria2_ready, config)),
    }
}

fn choose_direct(
    content_length: Option<u64>,
    aria2_ready: bool,
    config: &DownloadConfig,
) -> Engine {
    if !aria2_ready {
        return Engine::Http;
    }
    match content_length {
        Some(n) if n <= config.small_file_threshold_bytes => Engine::Http,
        Some(_) => Engine::Aria2,
        // 未知体积：有 aria2 用 aria2（大文件续传更稳）
        None => Engine::Aria2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_file_uses_http() {
        let cfg = DownloadConfig::default();
        assert_eq!(
            choose_engine(SourceKind::DirectFile, Some(1024), true, &cfg).unwrap(),
            Engine::Http
        );
        assert_eq!(
            choose_engine(
                SourceKind::DirectFile,
                Some(cfg.small_file_threshold_bytes),
                true,
                &cfg
            )
            .unwrap(),
            Engine::Http
        );
    }

    #[test]
    fn large_file_uses_aria2_when_ready() {
        let cfg = DownloadConfig::default();
        assert_eq!(
            choose_engine(
                SourceKind::DirectFile,
                Some(cfg.small_file_threshold_bytes + 1),
                true,
                &cfg
            )
            .unwrap(),
            Engine::Aria2
        );
        assert_eq!(
            choose_engine(
                SourceKind::DirectFile,
                Some(cfg.small_file_threshold_bytes + 1),
                false,
                &cfg
            )
            .unwrap(),
            Engine::Http
        );
    }

    #[test]
    fn stream_and_magnet_gates() {
        let cfg = DownloadConfig::default();
        assert!(matches!(
            choose_engine(SourceKind::Stream, None, true, &cfg),
            Err(ChooseError::StreamNeedsPageProbe)
        ));
        assert!(matches!(
            choose_engine(SourceKind::Magnet, None, true, &cfg),
            Err(ChooseError::MagnetDisabled)
        ));
        let mut on = cfg.clone();
        on.enable_magnet = true;
        assert_eq!(
            choose_engine(SourceKind::Magnet, None, true, &on).unwrap(),
            Engine::Aria2Magnet
        );
    }
}
