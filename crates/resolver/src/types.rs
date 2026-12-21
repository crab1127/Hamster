//! Resolver 之间流转的通用类型。
//!
//! 这里不碰数据库、不碰 HTTP 路由，只描述“一次解析得到了什么”。
//! 对外仍复用 `hdm-api-contract` 的 DTO，避免阶段 1 改坏现有接口。

use std::{path::PathBuf, time::Duration};

use hdm_api_contract::{
    DirectContent, GalleryDlContent, MediaType, ProbeResponseDTO, YtdlpContent,
};
use serde::{Deserialize, Serialize};

pub const RESOLVER_DIRECT: &str = "direct";
pub const RESOLVER_YTDLP: &str = "ytdlp";
pub const RESOLVER_GALLERYDL: &str = "gallerydl";
pub const RESOLVER_TORRENT: &str = "torrent";

/// 一个 Resolver 具备哪些能力。默认全关，适配器显式声明。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolverCapabilities {
    pub probe: bool,
    pub download: bool,
    pub playlist: bool,
    pub live: bool,
    pub quality_options: bool,
}

impl Default for ResolverCapabilities {
    fn default() -> Self {
        Self {
            probe: false,
            download: false,
            playlist: false,
            live: false,
            quality_options: false,
        }
    }
}

/// 统一清晰度选项。
///
/// `selector` 对上层不透明：yt-dlp 传 `137+ba`，自定义爬虫传自己的标识，
/// UI 只看 `id` / `label` / 分辨率等展示字段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QualityOption {
    pub id: String,
    pub label: String,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub ext: Option<String>,
    pub filesize: Option<u64>,
    pub protocol: Option<String>,
    pub selector: String,
}

impl QualityOption {
    /// 直链 / 图集这类没有档位选择的资源。
    pub fn original() -> Self {
        Self {
            id: "original".to_string(),
            label: "原始".to_string(),
            height: None,
            fps: None,
            ext: None,
            filesize: None,
            protocol: None,
            selector: String::new(),
        }
    }
}

/// 服务端 HEAD / Range 探测的结果，由调用方填好传给 Resolver。
/// 这样 resolver crate 不需要自己发网络请求，也不依赖 reqwest。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RemoteProbe {
    pub status: Option<u16>,
    pub content_type: Option<String>,
    pub content_length: Option<u64>,
}

/// 一次解析请求。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ResolverRequest {
    pub url: String,
    /// 从浏览器扩展透传的请求头；调用方保证已清洗 CR/LF。
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// HEAD / Range 结果；直链判定优先看它。
    #[serde(default)]
    pub remote: Option<RemoteProbe>,
}

/// 解析执行环境：工具路径与超时由调用方提供，crate 不负责安装工具。
#[derive(Debug, Clone)]
pub struct ResolverContext {
    pub ytdlp: Option<PathBuf>,
    pub gallerydl: Option<PathBuf>,
    pub ytdlp_timeout: Duration,
    pub gallery_timeout: Duration,
}

impl Default for ResolverContext {
    fn default() -> Self {
        Self {
            ytdlp: None,
            gallerydl: None,
            ytdlp_timeout: Duration::from_secs(30),
            gallery_timeout: Duration::from_secs(45),
        }
    }
}

/// 播放列表里的单条记录，阶段 1 只定义类型，订阅调度器后续使用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlaylistEntry {
    pub id: String,
    pub url: String,
    pub title: String,
    pub duration_ms: Option<i64>,
}

/// 直播间状态，阶段 1 只定义类型，直播间监听后续使用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LiveStatus {
    Unknown,
    NotLive,
    Live,
    Upcoming,
    Ended,
}

impl LiveStatus {
    pub fn is_live(self) -> bool {
        matches!(self, Self::Live | Self::Upcoming)
    }

    /// 落库与接口使用的稳定字符串。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::NotLive => "not_live",
            Self::Live => "live",
            Self::Upcoming => "upcoming",
            Self::Ended => "ended",
        }
    }
}

/// Resolver 解析出的原始载荷，仍使用现有 DTO 结构。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum ResolverPayload {
    Direct(DirectContent),
    Ytdlp(YtdlpContent),
    Gallery(GalleryDlContent),
}

/// 统一解析结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProbeResult {
    pub resolver_id: String,
    pub source_url: String,
    pub canonical_url: String,
    pub title: String,
    pub media_type: MediaType,
    pub is_playlist: bool,
    pub is_live: bool,
    pub entry_count: u32,
    pub qualities: Vec<QualityOption>,
    pub payload: ResolverPayload,
}

impl ProbeResult {
    pub fn has_qualities(&self) -> bool {
        !self.qualities.is_empty()
    }
}

/// 转回线上契约。阶段 1 不暴露 resolver_id，避免破坏现有 API。
impl From<ProbeResult> for ProbeResponseDTO {
    fn from(result: ProbeResult) -> Self {
        match result.payload {
            ResolverPayload::Direct(content) => Self::Direct(content),
            ResolverPayload::Ytdlp(content) => Self::Ytdlp(content),
            ResolverPayload::Gallery(content) => Self::GalleryDl(content),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_quality_is_stable() {
        let quality = QualityOption::original();
        assert_eq!(quality.id, "original");
        assert_eq!(quality.selector, "");
    }

    #[test]
    fn live_status_marks_upcoming_as_live() {
        assert!(LiveStatus::Live.is_live());
        assert!(LiveStatus::Upcoming.is_live());
        assert!(!LiveStatus::NotLive.is_live());
        assert!(!LiveStatus::Unknown.is_live());
        assert!(!LiveStatus::Ended.is_live());
    }
}
