//! 字幕域契约（迭代 21 / D-066）。
//!
//! 字幕是素材的 **sidecar**：不占素材表、不进网格，只在播放器浮层与字幕检索里出现。
//! 片段粒度是 VTT 的 cue 级 —— 「跳到那句话」的精度就等于 cue 起点。

use serde::{Deserialize, Serialize};

/// 一条字幕轨（按语言维度，一个素材通常只有一条）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleTrackDTO {
    pub lang: String,
    /// `downloaded` = 原站 CC / 自动字幕；`asr` = 本地转写（迭代 22）。
    pub source: String,
    pub segment_count: i64,
    pub created_at: String,
}

/// 播放器浮层用的单条片段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleSegmentDTO {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

/// 某个素材某个语言的全部片段，一个字符串给前端直接用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleSegmentsDTO {
    pub lang: String,
    pub source: String,
    pub segments: Vec<SubtitleSegmentDTO>,
}

/// 字幕检索请求。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SubtitleSearchRequest {
    pub query: String,
    /// `true` 走语义检索（窗口向量 + 文本模型），`false` 走字面（trigram / LIKE）。
    /// 语义模式下 `query` 是自然语言问题，不是待匹配的字面串。
    #[serde(default)]
    pub semantic: bool,
    /// 限定单个素材（详情面板内的“本片搜台词”）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u32>,
}

/// 一条字幕命中。
///
/// 带上素材摘要字段（而不是整份 `AssetDTO`）：检索结果列表只需要文件名 + 缩略图，
/// 前端拿 `asset_id` 自己拼缩略图 URL 即可，避免为大结果集反序列化整行。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleHitDTO {
    pub asset_id: String,
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    pub has_thumbnail: bool,
    pub lang: String,
    pub start_ms: i64,
    pub end_ms: i64,
    /// 命中片段本身（已裁到 `MAX_HIT_TEXT_CHARS`）。
    pub text: String,
    /// 前后各一条，用于结果列表里显示上下文。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_after: Option<String>,
    /// 余弦相似度；只有语义模式返回（与 `/api/search` 的 `score` 同约定）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleSearchResponse {
    pub items: Vec<SubtitleHitDTO>,
    /// 满足条件的片段总数（不受 limit / offset 影响）。
    pub total: i64,
    /// 命中的素材数（结果列表按素材分组时用）。
    pub asset_total: i64,
    /// 本次匹配走的路径：`trigram` / `like` / `semantic`。便于排查“为什么两字词慢”。
    pub matcher: String,
}

/// 补拉字幕的结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FetchSubtitleResponse {
    /// `created` = 拉到并入库；`none` = 原站没有字幕；`exists` = 本地已有不再拉。
    pub status: String,
    pub tracks: Vec<SubtitleTrackDTO>,
}

/// 本地转写（ASR）启动结果。
///
/// `status` 取值：`queued` 刚入队 / `no_tool` 缺 whisper 二进制或 ffmpeg /
/// `no_model` 缺 ggml 模型 / `unsupported` 该素材类型不支持。
/// 缺依赖仍返回 200（与 `FetchSubtitleResponse` 同约定），靠 `message` 告诉用户去装什么，
/// 前端把它当成可操作的提示而不是异常。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscribeStartResponse {
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    /// 给用户看的补充说明（缺什么、去哪装），`status = queued` 时通常为空。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub tracks: Vec<SubtitleTrackDTO>,
}

/// 转写任务状态（前端按钮轮询用）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscribeStatusDTO {
    pub asset_id: String,
    /// `none` 从没跑过 / `pending` 排队 / `running` 转写中 / `done` 完成 / `failed` 失败。
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
}

/// 命中片段展示长度上限，超出截断加省略号。
pub const MAX_HIT_TEXT_CHARS: usize = 120;
/// 单次字幕检索返回条数默认值与上限。
pub const DEFAULT_SUBTITLE_LIMIT: u32 = 20;
pub const MAX_SUBTITLE_LIMIT: u32 = 100;
/// 少于这个字符数走 `LIKE` 兜底（trigram 对 2 字符查询恒不命中）。
pub const TRIGRAM_MIN_CHARS: usize = 3;
