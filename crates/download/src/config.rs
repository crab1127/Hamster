//! 下载引擎配置。种子默认开启（aria2 只下不传），磁力本期只预留开关、默认关闭。

/// 默认：小于 10 MiB 的直链走 HTTP，不启 aria2。
pub const DEFAULT_SMALL_FILE_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadConfig {
    /// 小于等于该字节数 → HTTP；更大且 aria2 可用 → aria2。
    pub small_file_threshold_bytes: u64,
    /// `.torrent` 走 aria2。
    pub enable_torrent: bool,
    /// 预留：`magnet:?` 走 aria2。默认关。
    pub enable_magnet: bool,
}

impl Default for DownloadConfig {
    fn default() -> Self {
        Self {
            small_file_threshold_bytes: DEFAULT_SMALL_FILE_THRESHOLD_BYTES,
            enable_torrent: true,
            enable_magnet: false,
        }
    }
}

impl DownloadConfig {
    pub fn with_threshold(mut self, bytes: u64) -> Self {
        self.small_file_threshold_bytes = bytes;
        self
    }
}
