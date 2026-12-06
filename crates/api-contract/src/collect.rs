//! 素材采集：yt-dlp 搜索与下载任务契约（迭代 18 / D-061）。
//!
//! 命名上刻意区分两层：
//! - `Collect*` 是**采集入口**（关键词搜索、可达性状态）；
//! - `DownloadTask*` 是**下载任务**（一次真实的文件下载，可暂停 / 恢复）。
//!
//! 注意 `collect`（采集）与既有的 `collection`（智能合集）不是一回事。

use serde::{Deserialize, Serialize};

/// 搜索来源。`bilibili` 是默认与主用；`youtube` 命令层支持，能否用取决于网络可达性。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CollectProvider {
    Bilibili,
    Youtube,
}

impl CollectProvider {
    pub const ALL: [Self; 2] = [Self::Bilibili, Self::Youtube];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Bilibili => "bilibili",
            Self::Youtube => "youtube",
        }
    }

    /// 入库时写进 `assets.platform_source` 的展示名（D-062）。
    ///
    /// 用户看到的是「哔哩哔哩」而不是 `bilibili`；`platform_source` 是自由文本，
    /// 这里只是给一个合理默认值，用户可以改。
    pub const fn label(self) -> &'static str {
        match self {
            Self::Bilibili => "哔哩哔哩",
            Self::Youtube => "YouTube",
        }
    }

    /// 宽松解析：非法值回落到 `bilibili`（与 D-027「排序非法值回落默认」一致）。
    pub fn parse_loose(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("youtube") => Self::Youtube,
            _ => Self::Bilibili,
        }
    }

    /// 持久化的 `provider` 字符串 → 展示名；不认识的值返回 `None`（直链常见）。
    pub fn label_of(raw: Option<&str>) -> Option<&'static str> {
        match raw.map(str::trim) {
            Some("bilibili") => Some(Self::Bilibili.label()),
            Some("youtube") => Some(Self::Youtube.label()),
            _ => None,
        }
    }
}

/// 下载画质。`audio` 只留音轨（转 mp3），需要 ffmpeg。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CollectQuality {
    Best,
    P1080,
    P720,
    Audio,
}

impl CollectQuality {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Best => "best",
            Self::P1080 => "p1080",
            Self::P720 => "p720",
            Self::Audio => "audio",
        }
    }

    /// 宽松解析：非法值回落到 `best`。
    pub fn parse_loose(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("p1080") => Self::P1080,
            Some("p720") => Self::P720,
            Some("audio") => Self::Audio,
            _ => Self::Best,
        }
    }

    /// 是否必须要有 ffmpeg（抽音轨 / 转码）。
    pub const fn needs_ffmpeg(self) -> bool {
        matches!(self, Self::Audio)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CollectSearchItemDTO {
    /// 站点内 id（B 站是 `BV...`）。
    pub id: String,
    pub title: String,
    pub url: String,
    pub provider: String,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub view_count: Option<i64>,
    pub thumbnail_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CollectSearchResponseDTO {
    pub provider: String,
    pub keyword: String,
    pub items: Vec<CollectSearchItemDTO>,
    /// 命中 5 分钟缓存时为 true（此时 `elapsed_ms` 是 0）。
    pub cached: bool,
    pub elapsed_ms: u64,
}

/// 采集域可达性：页面顶部用它决定「搜索」是否可点、下载目录在哪。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CollectStatusDTO {
    /// yt-dlp 可用（缺失时搜索与下载都会被 409 挡住）。
    pub ready: bool,
    pub ytdlp_version: Option<String>,
    pub ffmpeg_ready: bool,
    pub download_dir: String,
    pub providers: Vec<String>,
    /// 同时下载的上限，超出的排队成 `queued`。
    pub max_concurrent: u32,
    /// 已经是 `ready` 之外的状态时给一句人话（例如「先去设置页安装 yt-dlp」）。
    pub note: Option<String>,
}

/// 下载任务状态机：`queued → preparing → downloading → completed`，
/// 另有 `paused` / `failed` / `cancelled` 三个旁支。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStateDto {
    Queued,
    Preparing,
    Downloading,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

impl DownloadStateDto {
    /// 处于这两个状态时会有进程在跑，`pause` / `cancel` 才有意义。
    pub const fn is_active(self) -> bool {
        matches!(self, Self::Preparing | Self::Downloading)
    }

    /// 是否已经终结（不可再继续）。
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DownloadTaskDTO {
    pub id: String,
    /// `search`（从结果里点下载）或 `url`（粘贴直链）。
    pub source: String,
    pub provider: Option<String>,
    pub video_id: Option<String>,
    pub url: String,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub thumbnail_url: Option<String>,
    pub quality: String,
    pub state: DownloadStateDto,
    /// 0.0..=1.0，**单调不减**（多格式文件的总量后到，不能让进度倒退）。
    pub progress: f32,
    pub bytes_downloaded: u64,
    pub bytes_total: u64,
    /// 瞬时速度（字节/秒），只有正在下载时才有值。
    pub speed_bps: Option<u64>,
    /// 估算剩余秒数，只有正在下载且总量已知时才有值。
    pub eta_seconds: Option<u64>,
    pub error: Option<String>,
    pub file_path: Option<String>,
    /// 入库后的素材 id；`None` 表示还没入库或入库被跳过（副本 / 超限）。
    pub asset_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

/// 发起下载。二选一：`url`（直链）或 `video_id + provider`（搜索结果）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateDownloadRequest {
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub video_id: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    /// 从搜索结果带过来的展示信息，避免服务端再解析一次。
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub uploader: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    /// 缺省 `best`。
    #[serde(default)]
    pub quality: Option<String>,
}
