//! 采集：解析与下载任务契约。
//!
//! 接口分两步，语义不重叠：
//! - **解析接口只读**：返回 `{ kind, content }`，告诉前端这是哪类资源、可选哪些项；
//! - **建任务接口是唯一写入口**：`{ kind, selection }` 收到即入队开始下载。
//!
//! 类型（[`CollectKind`]）可扩展：新增类型时加枚举值 + 对应的 content / selection 结构。
//! 浏览器扩展与内置嗅探浮层复用同一套结构。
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
    /// yt-dlp 可用（缺失时搜索与站点页下载会被 409 挡住）。
    pub ready: bool,
    pub ytdlp_version: Option<String>,
    /// aria2-next 可用（通用直链 / 种子下载）。
    #[serde(default)]
    pub aria2_ready: bool,
    #[serde(default)]
    pub aria2_version: Option<String>,
    /// gallery-dl 可用（图集解析）。
    #[serde(default)]
    pub gallerydl_ready: bool,
    #[serde(default)]
    pub gallerydl_version: Option<String>,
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

/// SSE 事件名：下载任务状态 / 进度变化。载荷见 [`CollectTaskEventPayload`]。
pub const COLLECT_TASK_CHANGED_EVENT: &str = "collect://task-changed";

/// `collect://task-changed` 的载荷。前端收到后刷新任务列表即可，
/// 不要在事件里塞完整 DTO（进度会随每次输出打几十次）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CollectTaskEventPayload {
    pub task_id: String,
    /// 目标库 id，前端按当前库过滤，避免串库刷新。
    pub library_id: String,
    pub state: DownloadStateDto,
    /// 0.0..=1.0，单调不减。
    pub progress: f32,
}

// ============ 任务类型 ============

/// 采集任务类型。数组顺序即展示顺序；新类型直接往后加。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CollectKind {
    /// 直链（含图片）：HTTP / aria2 直接下载。
    Direct,
    /// 站点页面：yt-dlp 下载。
    Ytdlp,
    /// 图集 / 漫画页：gallery-dl 下载整集。
    GalleryDl,
    /// 种子文件（`.torrent` 上传）：aria2 下载。
    Torrent,
    /// 磁力链接（预留，本期不实现）。
    Magnet,
    /// 流媒体分片（预留）。
    Stream,
    /// 播放列表（预留）。
    Playlist,
    /// 截图：前端截好 PNG（base64）后建任务，服务端落盘并入库为截图素材。
    Screenshot,
    /// 直播录制：解析带回的拉流地址交给 ffmpeg 拷流。
    Live,
    /// 自定义扩展类型（预留）。
    Custom,
}

impl CollectKind {
    pub const ALL: [Self; 10] = [
        Self::Direct,
        Self::Ytdlp,
        Self::GalleryDl,
        Self::Torrent,
        Self::Magnet,
        Self::Stream,
        Self::Playlist,
        Self::Screenshot,
        Self::Live,
        Self::Custom,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Ytdlp => "ytdlp",
            Self::GalleryDl => "gallery_dl",
            Self::Torrent => "torrent",
            Self::Magnet => "magnet",
            Self::Stream => "stream",
            Self::Playlist => "playlist",
            Self::Screenshot => "screenshot",
            Self::Live => "live",
            Self::Custom => "custom",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Direct => "直链",
            Self::Ytdlp => "站点视频",
            Self::GalleryDl => "图集",
            Self::Torrent => "种子",
            Self::Magnet => "磁力",
            Self::Stream => "流媒体",
            Self::Playlist => "播放列表",
            Self::Screenshot => "截图",
            Self::Live => "直播",
            Self::Custom => "自定义",
        }
    }

    pub fn parse_loose(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        Self::ALL.into_iter().find(|kind| kind.as_str() == trimmed)
    }

    /// 本期已实现、能真正建任务的类型。
    pub const fn is_supported(self) -> bool {
        matches!(
            self,
            Self::Direct
                | Self::Ytdlp
                | Self::GalleryDl
                | Self::Torrent
                | Self::Screenshot
                | Self::Live
        )
    }
}

/// 媒体大类（展示用，不参与下载分流）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaType {
    Video,
    Audio,
    Image,
    Playlist,
    Unknown,
}

// ============ 解析（只读） ============

/// `POST /api/collect/probe` 请求体。
///
/// `referer` / `cookie` / `user_agent` 由扩展从原请求头透传（与 `ImportUrlRequest` 同语义）：
/// 只用于本次解析，不落盘、不记日志。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProbeRequest {
    pub url: String,
    #[serde(default)]
    pub referer: Option<String>,
    #[serde(default)]
    pub cookie: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
}

/// 直链（含图片）解析结果。下载走 HTTP / aria2。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DirectContent {
    /// 原始输入地址（去 fragment）。
    pub url: String,
    /// 最终地址（跟随重定向后的地址）；通常与 `url` 相同。
    pub canonical_url: String,
    /// 建议文件名（已清洗；用户建任务时可改）。
    pub file_name: String,
    /// 推断出的后缀名（不带点）。
    pub extension: Option<String>,
    /// HEAD 得到的大小（字节）；未知为 `None`。
    pub size: Option<u64>,
    pub media_type: MediaType,
    /// 命中 5 分钟直链缓存时为 true（此时 `elapsed_ms` 是 0）。
    pub cached: bool,
    pub elapsed_ms: u64,
}

/// 一个可选格式。字段都可能缺：直链 / HLS 常常只有 `ext` 与 `protocol`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProbeFormatDTO {
    pub format_id: String,
    /// 真正传给下载接口的值：纯视频轨会被拼成 `137+ba`，前端原样透传即可。
    /// 直播轨音画合一，selector 就是 `format_id`。
    pub selector: String,
    pub ext: Option<String>,
    pub height: Option<i64>,
    pub fps: Option<f64>,
    /// `none` 表示纯音频轨。
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub filesize: Option<i64>,
    pub protocol: Option<String>,
    /// 展示用标签，服务端拼好（`1080p · mp4 · 42.1 MB`），前端不必再拼一次。
    /// 直播优先用站点档名 `format_note`。
    pub label: String,
    /// yt-dlp 给的拉流地址。直播建任务时原样带回，点播可忽略。
    #[serde(default)]
    pub url: Option<String>,
    /// 站点档名，例如 B 站直播的「超清」。
    #[serde(default)]
    pub format_note: Option<String>,
    /// `none` 表示没有独立音轨文件；直播 FLV 仍可能内含声音。
    #[serde(default)]
    pub audio_ext: Option<String>,
    /// 拉这条流需要的请求头（Referer / UA 等）。
    #[serde(default)]
    pub http_headers: Option<std::collections::BTreeMap<String, String>>,
}

/// 站点页（yt-dlp）解析结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct YtdlpContent {
    /// 原始输入地址（去 fragment）。
    pub url: String,
    /// yt-dlp 给的规范化地址；通常与 `url` 相同。
    pub canonical_url: String,
    pub title: String,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub thumbnail_url: Option<String>,
    /// `bilibili` / `youtube`；认不出为 `None`。
    pub provider: Option<String>,
    pub media_type: MediaType,
    pub is_playlist: bool,
    /// yt-dlp 标记为直播 / 未开播；直播无固定时长，前端据此显示对应提示。
    #[serde(default)]
    pub is_live: bool,
    pub entry_count: u32,
    pub formats: Vec<ProbeFormatDTO>,
    /// 命中 5 分钟缓存时为 true（此时 `elapsed_ms` 是 0）。
    pub cached: bool,
    pub elapsed_ms: u64,
}

/// 图集预览条目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GalleryItemDTO {
    /// 1 起的序号。
    pub index: u32,
    pub url: String,
    pub file_name: String,
    pub extension: Option<String>,
}

/// 图集（gallery-dl）解析结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GalleryDlContent {
    pub url: String,
    pub title: String,
    /// 实际解析到的条目数（可能大于 `items.len()`，`items` 只是前 80 项预览）。
    pub entry_count: u32,
    pub items: Vec<GalleryItemDTO>,
}

/// 种子内的一个文件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TorrentFileDTO {
    /// 1 起的序号，与 aria2 `--select-file` 一致。
    pub index: u32,
    /// 种子内相对路径。
    pub path: String,
    pub size: u64,
}

/// 种子解析结果。上传后服务端暂存内容并给出 token，建任务时带回。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TorrentContent {
    /// 暂存 token（30 分钟内有效，建任务时消费掉）。
    pub token: String,
    /// 种子名称（通常为顶层目录名）。
    pub name: String,
    pub total_size: u64,
    pub files: Vec<TorrentFileDTO>,
    /// 暂存过期时间 RFC3339。
    pub expires_at: String,
}

/// `POST /api/collect/probe` 响应：`{ kind, content }`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "content", rename_all = "snake_case")]
pub enum ProbeResponseDTO {
    Direct(DirectContent),
    Ytdlp(YtdlpContent),
    GalleryDl(GalleryDlContent),
    Torrent(TorrentContent),
}

impl ProbeResponseDTO {
    pub const fn kind(&self) -> CollectKind {
        match self {
            Self::Direct(_) => CollectKind::Direct,
            Self::Ytdlp(_) => CollectKind::Ytdlp,
            Self::GalleryDl(_) => CollectKind::GalleryDl,
            Self::Torrent(_) => CollectKind::Torrent,
        }
    }
}

// ============ 建任务（唯一写入口） ============

/// 建任务时的公共可选项。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskOptions {
    /// 目标库；缺省时用 `collect.default_library_id`。
    #[serde(default)]
    pub library_id: Option<String>,
    /// 下载后的文件名（不含目录；后缀可省，由 `extension` / 来源推断）。
    #[serde(default)]
    pub file_name: Option<String>,
    /// 文件类型分类（自由文本，如 `video` / `audio` / `image` / `document`）。
    #[serde(default)]
    pub file_type: Option<String>,
    /// 文件后缀名（不带点，如 `mp4` / `jpg`）。
    #[serde(default)]
    pub extension: Option<String>,
    /// 防盗链 Referer（页面 URL）。随任务落库，重启后重试仍可用。
    #[serde(default)]
    pub referer: Option<String>,
    /// 可选的 User-Agent；同样随任务落库。
    #[serde(default)]
    pub user_agent: Option<String>,
    /// 原站 Cookie（防盗链 / 登录态）。随任务落库供重试沿用；
    /// 不对外暴露到 DTO / 列表响应，也不写日志。
    #[serde(default)]
    pub cookie: Option<String>,
}

/// 直链任务的选择信息。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DirectSelection {
    pub url: String,
    #[serde(flatten)]
    pub options: TaskOptions,
}

/// 站点页任务的选择信息。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct YtdlpSelection {
    pub url: String,
    /// 画质档（`best` / `p1080` / `p720` / `audio`）；给了 `format_id` 时以 `format_id` 为准。
    #[serde(default)]
    pub quality: Option<String>,
    /// 解析返回的格式选择器（如 `137+ba`）；为空则按 `quality` 走。
    #[serde(default)]
    pub format_id: Option<String>,
    /// 解析带过来的展示 / 回填信息，避免服务端再解析一次。
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub uploader: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    /// 解析识别为直播间（非回放 / 播放列表）：建任务时自动登记直播间监听并绑定录制场次。
    #[serde(default)]
    pub is_live: bool,
    #[serde(flatten)]
    pub options: TaskOptions,
}

/// 直播录制任务：解析页把选中轨的拉流参数原样带过来，开录时不再二次解析。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveSelection {
    /// 直播间页面地址，用于去重、监听和界面展示。
    pub url: String,
    /// probe 返回的拉流地址（FLV 或 m3u8）。
    pub stream_url: String,
    /// `https` / `m3u8` 等，决定 ffmpeg 输入与封装。
    #[serde(default)]
    pub protocol: Option<String>,
    /// `flv` / `fmp4` 等。
    #[serde(default)]
    pub ext: Option<String>,
    #[serde(default)]
    pub format_id: Option<String>,
    #[serde(default)]
    pub format_note: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub uploader: Option<String>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(flatten)]
    pub options: TaskOptions,
}

/// 图集任务的选择信息（整集下载）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GalleryDlSelection {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(flatten)]
    pub options: TaskOptions,
}

/// 种子任务的选择信息。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TorrentSelection {
    /// 种子上传解析返回的 token。
    pub token: String,
    /// 只下载这些文件序号（1 起，对应 `files[].index`）；空 / 缺省 = 全部。
    #[serde(default)]
    pub files: Option<Vec<u32>>,
    #[serde(flatten)]
    pub options: TaskOptions,
}

/// 截图任务的选择信息：PNG 字节（base64）由前端上传，服务端落盘后建任务入库。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScreenshotSelection {
    /// PNG 字节的 base64（可带 `data:image/png;base64,` 前缀）。
    pub base64: String,
    /// `page`（整页）或 `region`（区域）；缺省按整页。
    #[serde(default)]
    pub shot_kind: Option<String>,
    /// 截的是哪个页面（只用于回填来源，服务端不访问它）。
    #[serde(default)]
    pub page_url: Option<String>,
    /// 截图标题（用于起文件名）。
    #[serde(default)]
    pub title: Option<String>,
    #[serde(flatten)]
    pub options: TaskOptions,
}

/// `POST /api/collect/tasks` 请求体：`{ kind, selection }`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "selection", rename_all = "snake_case")]
pub enum CreateTaskRequest {
    Direct(DirectSelection),
    Ytdlp(YtdlpSelection),
    GalleryDl(GalleryDlSelection),
    Torrent(TorrentSelection),
    Screenshot(ScreenshotSelection),
    Live(LiveSelection),
}

impl CreateTaskRequest {
    pub const fn kind(&self) -> CollectKind {
        match self {
            Self::Direct(_) => CollectKind::Direct,
            Self::Ytdlp(_) => CollectKind::Ytdlp,
            Self::GalleryDl(_) => CollectKind::GalleryDl,
            Self::Torrent(_) => CollectKind::Torrent,
            Self::Screenshot(_) => CollectKind::Screenshot,
            Self::Live(_) => CollectKind::Live,
        }
    }

    pub fn options(&self) -> &TaskOptions {
        match self {
            Self::Direct(sel) => &sel.options,
            Self::Ytdlp(sel) => &sel.options,
            Self::GalleryDl(sel) => &sel.options,
            Self::Torrent(sel) => &sel.options,
            Self::Screenshot(sel) => &sel.options,
            Self::Live(sel) => &sel.options,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DownloadTaskDTO {
    pub id: String,
    /// 目标库 id。
    pub library_id: String,
    /// 任务类型：`direct` / `ytdlp` / `gallery_dl` / `torrent` / `screenshot` / `live`。
    pub kind: String,
    /// `search`（从结果里点下载）或 `url`（粘贴链接）。
    pub source: String,
    pub provider: Option<String>,
    pub video_id: Option<String>,
    pub url: String,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub duration_ms: Option<i64>,
    pub thumbnail_url: Option<String>,
    pub quality: String,
    /// 来源解析方式：`direct` / `ytdlp` / `gallerydl` / `torrent`（0004 migration）。
    /// 与 `engine` 分离；旧客户端可忽略。
    #[serde(default)]
    pub resolver_id: Option<String>,
    /// 统一清晰度 id；yt-dlp 任务当前与 format_id 对齐，其余为 `original`。
    #[serde(default)]
    pub quality_id: Option<String>,
    /// `ytdlp`（默认）或 `aria2` / `gallerydl` / `http`。
    #[serde(default = "default_engine_ytdlp")]
    pub engine: String,
    /// 用户指定的输出文件名（不含目录）。
    pub file_name: Option<String>,
    /// 用户指定的文件类型分类。
    pub file_type: Option<String>,
    /// 用户指定的后缀名（不带点）。
    pub extension: Option<String>,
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
    /// 任务被领取开始执行的时间；直播录制用它做时长回退。
    #[serde(default)]
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

fn default_engine_ytdlp() -> String {
    "ytdlp".to_string()
}

// ============ 订阅（Step 4 / 播放列表监听） ============

/// 订阅类型。当前实现 `playlist`，`live` 为 Step 5 预留。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubscribeKind {
    Playlist,
    Live,
}

impl SubscribeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Playlist => "playlist",
            Self::Live => "live",
        }
    }
}

/// `GET /api/collect/subscriptions` 的元素。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubscribeTargetDTO {
    pub id: String,
    pub kind: SubscribeKind,
    pub resolver_id: String,
    pub source_url: String,
    pub title: Option<String>,
    pub library_id: String,
    pub enabled: bool,
    pub interval_seconds: i64,
    /// 直播间录制任务的领取优先级：数值越大越优先拿到并发空位（默认 0，播放列表恒为 0）。
    #[serde(default)]
    pub priority: i64,
    pub last_checked_at: Option<String>,
    pub last_error: Option<String>,
    pub consecutive_failures: i64,
    /// 已发现条目数 / 已入队数 / 入队失败数。
    pub total_entries: i64,
    pub queued_entries: i64,
    pub failed_entries: i64,
    /// 直播间：最近一次检查确认正在开播。
    #[serde(default)]
    pub is_live: bool,
    /// 直播间：当前绑定任务仍在排队或录制。
    #[serde(default)]
    pub is_recording: bool,
    /// 直播间：用户对本场主动停止或取消，调度器不会自动续录。
    #[serde(default)]
    pub user_stopped: bool,
    /// 直播间：当前活跃场次绑定的任务 id。
    #[serde(default)]
    pub current_task_id: Option<String>,
    /// 直播间：当前活跃场次 id。
    #[serde(default)]
    pub current_session_id: Option<String>,
    /// 直播间：历史场次总数（含当前）。
    #[serde(default)]
    pub session_count: i64,
    pub created_at: String,
}

/// 直播间的一场录制记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveSessionDTO {
    pub id: String,
    pub watch_target_id: String,
    pub session_key: String,
    pub status: String,
    pub task_id: Option<String>,
    /// 绑定任务的当前状态；任务已删除时为空。
    #[serde(default)]
    pub task_state: Option<String>,
    /// 用户对本场主动停止或取消。
    #[serde(default)]
    pub user_stopped: bool,
    pub title: Option<String>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub last_seen_live_at: Option<String>,
}

/// `POST /api/collect/subscriptions` 请求体。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateSubscribeRequest {
    pub kind: SubscribeKind,
    pub url: String,
    /// 目标库；缺省用 collect 默认库。
    pub library_id: Option<String>,
    /// 解析器；缺省 `ytdlp`。
    pub resolver_id: Option<String>,
    /// 统一清晰度；播放列表条目下载时的默认档。
    pub quality_id: Option<String>,
    /// yt-dlp 格式选择器（优先于 quality_id）。
    pub format_id: Option<String>,
    pub title: Option<String>,
    /// 请求头（Cookie / Referer 等）。数组形式避免 map 的键顺序问题。
    pub headers: Vec<(String, String)>,
    /// 检查间隔（秒）；缺省取设置页「订阅检查间隔」的配置（播放列表默认 3600 / 直播间 300），
    /// 小于 60 按 60 算。
    pub interval_seconds: Option<i64>,
    /// 仅直播间：录制任务的领取优先级（缺省 0，范围 -100..=100）；数值越大越优先拿到并发空位，
    /// 播放列表订阅传非 0 会被拒绝。
    pub priority: Option<i64>,
}

impl Default for SubscribeKind {
    fn default() -> Self {
        Self::Playlist
    }
}
