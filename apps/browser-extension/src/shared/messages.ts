/**
 * 扩展内部的消息协议。
 *
 * 分工（popup 已下线，侧栏是唯一扩展页面，D-075）：
 * - 侧栏 → service worker：查本地服务端状态（sw 有 host_permissions，能直连 127.0.0.1）、
 *   取当前标签页的网络嗅探结果（webRequest 只在 sw 里有）、**所有入库请求**（批次 5）
 * - 侧栏 → content script：嗅探当前页的全部素材（DOM 嗅探，批次 3）
 * - content script → service worker：**持续**上报 `performance` 里新出现的资源（D-074，
 *   这条通道同时兼顾「唤醒 service worker」——webRequest 事件唤不醒它）
 * - 右键菜单（background）→ 侧栏：单张收藏后的进度广播；剪藏 / 截图走 content script
 *
 * 所有消息都带 `mediaforge:` 前缀，避免和页面上其它脚本的消息撞车。
 * 网络请求一律走 service worker：扩展页面（侧栏）没有服务端源的 host 权限，
 * 而 sw 的 fetch 不受 CORS 限制（D-064）。
 */
import type { MediaResourceHint, MediaSniffResult, NetworkSnapshot } from "./media";

export const MESSAGE = {
  health: "mediaforge:health",
  pageMedia: "mediaforge:page-media",
  sniff: "mediaforge:sniff",
  network: "mediaforge:network",
  resourceHints: "mediaforge:resource-hints",
  importUrl: "mediaforge:import-url",
  collectCreate: "mediaforge:collect-create",
  collectList: "mediaforge:collect-list",
  probe: "mediaforge:probe",
  clipExtract: "mediaforge:clip-extract",
  /** 截图：准备页面（隐藏 fixed 元素）并回传尺寸。 */
  capturePrepare: "mediaforge:capture-prepare",
  /** 截图：滚到指定位置并回传实际 scrollY。 */
  captureScroll: "mediaforge:capture-scroll",
  /** 截图：还原页面（取消隐藏、回到原滚动位置）。 */
  captureRestore: "mediaforge:capture-restore",
  /** 区域截图：在页面上铺遮罩让用户拖框。 */
  captureRegion: "mediaforge:capture-region",
  recent: "mediaforge:recent",
  recentPush: "mediaforge:recent-push",
} as const;

/** 与服务端 `/api/health` 的响应字段一一对应（crates/api-contract/src/common.rs）。 */
export interface HealthPayload {
  status: string;
  version: string;
}

export interface PageMediaSummary {
  imageCount: number;
  videoCount: number;
  pageUrl: string;
  pageTitle: string;
}

/**
 * 探活结果。
 *
 * `baseUrl` 是**实际连上**的地址——桌面版端口可能漂移，不能拿首选地址代替。
 * 失败时带 `tried`（试过的全部地址），界面要能说清“这些地址都没应答”，
 * 而不是干巴巴一句“未连接”。
 */
export type HealthReply =
  | { ok: true; baseUrl: string; health: HealthPayload }
  | { ok: false; error: string; tried: string[] };

export type PageMediaReply = { ok: true; page: PageMediaSummary } | { ok: false; error: string };

/** 嗅探结果：`result` 里带 items、跳过计数与是否被截断。 */
export type SniffReply = { ok: true; result: MediaSniffResult } | { ok: false; error: string };

/** 网络嗅探结果：后台按 tab 攒的那份快照。 */
export type NetworkReply =
  | { ok: true; snapshot: NetworkSnapshot }
  | { ok: false; error: string };

// ============ 入库（批次 5 / D-071）============

/** `POST /api/import/url` 请求体，与契约 `ImportUrlRequest` 一一对应（snake_case）。 */
export interface ImportUrlRequest {
  url: string;
  /** 页面地址：服务端拿它当 Referer 绕防盗链，并回填 platform_source。 */
  referer?: string;
  /** 期望文件名；最终扩展名以服务端解析出的文件魔数为准。 */
  file_name?: string;
  /** 浏览器原请求的 Cookie，仅本次下载使用；服务端不落盘、不记日志。 */
  cookie?: string;
  /** 浏览器原请求的 User-Agent；缺省用服务端默认值。 */
  user_agent?: string;
}

/** `POST /api/import/url` 201 响应，与契约 `ImportUrlResponse` 一一对应。 */
export interface ImportUrlResult {
  asset_id: string;
  deduped: boolean;
  file_name: string;
  mime_type?: string;
  file_size?: number;
  width?: number;
  height?: number;
}

/** 非 2xx 的错误体（契约 `ErrorResponse` → `ErrorBody`）。 */
export interface ApiErrorBody {
  code: string;
  message: string;
}

/**
 * 所有服务端调用的统一回包。
 *
 * `code` 是服务端错误码（INVALID_URL / UNSUPPORTED_TYPE / FETCH_FAILED / TOOL_NOT_READY …），
 * 侧栏把它翻译成人话显示在失败的那一条上；`NETWORK` / `OFFLINE` 是扩展侧自己造的。
 */
export type ApiReply<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; status: number | null };

export type ImportReply = ApiReply<ImportUrlResult>;

// ============ 采集解析 / 建任务（与 crates/api-contract/src/collect.rs 对齐）============

/** 任务类型（可扩展）；本期实现 direct / ytdlp / gallery_dl / torrent / screenshot。 */
export type CollectKind =
  | "direct"
  | "ytdlp"
  | "gallery_dl"
  | "torrent"
  | "screenshot"
  | "live"
  | "magnet"
  | "stream"
  | "playlist"
  | "custom";

export type MediaType = "video" | "audio" | "image" | "playlist" | "unknown";

export interface DirectContent {
  url: string;
  canonical_url: string;
  file_name: string;
  extension?: string | null;
  size?: number | null;
  media_type: MediaType;
  cached: boolean;
  elapsed_ms: number;
}

/** 一个可选格式（契约 `ProbeFormatDTO`）。字段都可能缺：直链 / HLS 常常只有 ext 与 protocol。 */
export interface ProbeFormat {
  format_id: string;
  /** 真正传给下载接口的值：纯视频轨已拼成 `137+ba`，原样透传。 */
  selector: string;
  ext?: string | null;
  height?: number | null;
  fps?: number | null;
  vcodec?: string | null;
  acodec?: string | null;
  filesize?: number | null;
  protocol?: string | null;
  /** 服务端拼好的展示标签（`1080p · mp4 · 42.1 MB`），前端不必再拼。 */
  label: string;
  url?: string | null;
  format_note?: string | null;
  audio_ext?: string | null;
  http_headers?: Record<string, string> | null;
}

export interface YtdlpContent {
  url: string;
  canonical_url: string;
  title: string;
  uploader?: string | null;
  duration_ms?: number | null;
  thumbnail_url?: string | null;
  provider?: string | null;
  media_type: MediaType;
  is_playlist?: boolean;
  is_live?: boolean;
  entry_count?: number;
  formats: ProbeFormat[];
  cached?: boolean;
  elapsed_ms?: number;
}

export interface GalleryItem {
  index: number;
  url: string;
  file_name: string;
  extension?: string | null;
}

export interface GalleryDlContent {
  url: string;
  title: string;
  entry_count: number;
  items: GalleryItem[];
}

export interface TorrentFile {
  index: number;
  path: string;
  size: number;
}

export interface TorrentContent {
  token: string;
  name: string;
  total_size: number;
  files: TorrentFile[];
  expires_at: string;
}

/** `POST /api/collect/probe` 响应：`{ kind, content }`。 */
export type ProbeResponse =
  | { kind: "direct"; content: DirectContent }
  | { kind: "ytdlp"; content: YtdlpContent }
  | { kind: "gallery_dl"; content: GalleryDlContent }
  | { kind: "torrent"; content: TorrentContent };

/** `POST /api/collect/probe` 请求体（契约 `ProbeRequest`）。 */
export interface ProbeRequest {
  url: string;
  referer?: string;
  cookie?: string;
  user_agent?: string;
}

/** 建任务公共可选项。 */
export interface TaskOptions {
  library_id?: string;
  /** 下载后的文件名（不含目录；后缀可省）。 */
  file_name?: string;
  /** 文件类型分类（自由文本，如 video / audio / image）。 */
  file_type?: string;
  /** 文件后缀名（不带点，如 mp4）。 */
  extension?: string;
  /** 防盗链 Referer，随任务落库。 */
  referer?: string;
  /** 可选 User-Agent，随任务落库。 */
  user_agent?: string;
  /** 原站 Cookie（防盗链 / 登录态），随任务落库供重试沿用；服务端不对外返回。 */
  cookie?: string;
}

export interface DirectSelection extends TaskOptions {
  url: string;
}

export interface YtdlpSelection extends TaskOptions {
  url: string;
  quality?: string;
  /** 解析返回的格式选择器（如 `137+ba`）；为空则按 quality 走。 */
  format_id?: string;
  title?: string;
  uploader?: string;
  duration_ms?: number;
  thumbnail_url?: string;
  provider?: string;
}

export interface LiveSelection extends TaskOptions {
  url: string;
  stream_url: string;
  protocol?: string;
  ext?: string;
  format_id?: string;
  format_note?: string;
  title?: string;
  uploader?: string;
  thumbnail_url?: string;
  provider?: string;
}

export interface GalleryDlSelection extends TaskOptions {
  url: string;
  title?: string;
}

export interface TorrentSelection extends TaskOptions {
  token: string;
  /** 只下载这些文件序号（1 起）；缺省全部。 */
  files?: number[];
}

/** 截图任务：PNG 字节以 base64 提交，服务端落盘后入队保存。 */
export interface ScreenshotSelection extends TaskOptions {
  /** PNG 的 base64（可带 `data:image/png;base64,` 前缀）。 */
  base64: string;
  /** 整页还是区域截图。 */
  shot_kind?: "page" | "region";
  page_url?: string;
  title?: string;
}

/** `POST /api/collect/tasks` 请求体：`{ kind, selection }`。 */
export type CollectCreateRequest =
  | { kind: "direct"; selection: DirectSelection }
  | { kind: "ytdlp"; selection: YtdlpSelection }
  | { kind: "gallery_dl"; selection: GalleryDlSelection }
  | { kind: "torrent"; selection: TorrentSelection }
  | { kind: "screenshot"; selection: ScreenshotSelection }
  | { kind: "live"; selection: LiveSelection };

export type ProbeReply = ApiReply<ProbeResponse>;

/** 采集任务在扩展侧需要的字段（`DownloadTaskDTO` 的子集，snake_case）。 */
export interface CollectTaskView {
  id: string;
  url: string;
  title: string | null;
  state:
    | "queued"
    | "preparing"
    | "downloading"
    | "paused"
    | "completed"
    | "failed"
    | "cancelled";
  progress: number;
  error: string | null;
  asset_id: string | null;
  provider: string | null;
}

export type CollectCreateReply = ApiReply<CollectTaskView>;
export type CollectListReply = ApiReply<CollectTaskView[]>;

// ============ 网页素材：链接 / 摘录（迭代 23 / D-074）============

/** `POST /api/assets/links` 请求体：收藏一个网址（「稍后阅读」就是它）。 */
export interface CreateLinkRequest {
  url: string;
  title?: string;
}

/** `POST /api/assets/texts` 请求体：保存选中文字，正文进素材的描述字段。 */
export interface CreateTextRequest {
  url?: string;
  title?: string;
  content: string;
}

/** 新建结果；`deduped=true` 表示这个网址之前已经收藏过。 */
export interface CreateWebAssetResult {
  asset: { id: string; file_name: string };
  deduped: boolean;
}

// ============ 网页剪藏（迭代 24）============

/** 正文里的一张图：`url` 已按页面地址解析成绝对地址。 */
export interface ClipImageRef {
  url: string;
  alt?: string;
}

/** content script 提取出来的正文。 */
export interface ClipExtractResult {
  title: string;
  markdown: string;
  images: ClipImageRef[];
}

/** 提取失败（首页 / 纯列表页 / 纯图片墙都提不出正文），调用方退回「只存链接」。 */
export type ClipExtractReply =
  | { ok: true; result: ClipExtractResult }
  | { ok: false; error: string };

/** `POST /api/assets/clips` 请求体，与契约 `CreateClipRequest` 一一对应。 */
export interface CreateClipRequest {
  url: string;
  title?: string;
  markdown: string;
  images: ClipImageRef[];
  /** 原站请求头：图片防盗链要用，与 import 同一套（只存在 sw 内存里）。 */
  cookie?: string;
  user_agent?: string;
}

/** `POST /api/assets/clips` 响应，与契约 `ClipCreateResponse` 一一对应。 */
export interface CreateClipResult extends CreateWebAssetResult {
  images_saved: number;
  images_failed: number;
}

// ============ 网页截图（迭代 25 / D-076）============

/** 页面尺寸快照，逐屏拼接靠它算需要截几屏。长度单位都是 CSS 像素。 */
export interface CaptureMetrics {
  /** 当前滚动位置。 */
  scrollY: number;
  viewportHeight: number;
  viewportWidth: number;
  /** 整页高度（含视口外）。超过上限时由 service worker 截断。 */
  pageHeight: number;
  /** 设备像素比：拼图画布要按它放大，否则高分屏会糊。 */
  dpr: number;
  /** 页面能不能滚动。锁死 `overflow` 的站点只能截可见区域。 */
  scrollable: boolean;
}

export type CaptureMetricsReply = { ok: true; metrics: CaptureMetrics } | { ok: false; error: string };

/** 滚动后的实际位置：最后一行屏可能因为到底了而没有滚满一屏。 */
export interface CaptureScrollResult {
  scrollY: number;
}

export type CaptureScrollReply =
  | { ok: true; result: CaptureScrollResult }
  | { ok: false; error: string };

/** 区域截图的选区（视口坐标系，CSS 像素）。 */
export interface CaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

export type CaptureRegionReply =
  | { ok: true; region: CaptureRegion }
  | { ok: false; error: string };

/** `POST /api/assets/screenshots` 的查询参数（请求体是 PNG 原始字节）。 */
export interface ScreenshotQuery {
  /** 截的哪个页面，服务端只用来回填来源，不访问它。 */
  page_url?: string;
  title?: string;
  kind: "page" | "region";
}

/** 截图入库结果（契约 `ScreenshotCreateResponse` 的子集）。 */
export interface ScreenshotResult {
  asset: { id: string; file_name: string; capture_kind?: "page" | "region" };
  deduped: boolean;
}

/** 「最近入库」：右键单张收藏与侧栏批量入库共用一份记录。 */
export interface RecentItem {
  key: string;
  kind: "image" | "video" | "audio" | "page";
  label: string;
  url: string;
  status: "done" | "deduped" | "collecting" | "error";
  detail: string;
  at: number;
}

export type RecentReply = ApiReply<RecentItem[]>;

export interface ExtensionMessage {
  type: (typeof MESSAGE)[keyof typeof MESSAGE];
  /** 仅 `health`：跳过缓存地址，强制重扫端口区间。 */
  force?: boolean;
  /** 仅 `network`：要取哪个标签页的记录。 */
  tabId?: number;
  /** 仅 `resourceHints`：内容脚本这一批新观察到的资源（D-074）。 */
  hints?: MediaResourceHint[];
  /** 仅 `resourceHints`：这批来自子框架（iframe 里的播放器／广告位）。 */
  subframe?: boolean;
  /** 仅 `importUrl`。 */
  import?: ImportUrlRequest;
  /**
   * 仅 `importUrl` / `collectCreate`：浏览器实际加载的地址（B 站首页是 AVIF），
   * 与入库地址不同。请求头挂在这个地址上，不能拿入库地址去查。
   */
  requestUrl?: string;
  /** 仅 `collectCreate`。 */
  collect?: CollectCreateRequest;
  /** 仅 `probe`：要解析的链接（用户拖进来 / 粘贴进来的地址）。 */
  probe?: ProbeRequest;
  /** 仅 `captureScroll`：目标滚动位置（CSS 像素）。 */
  top?: number;
  /** 仅 `recentPush` / `collectCreate`：写入「最近入库」的条目（collectCreate 时由后台补终态回写）。 */
  recentItem?: RecentItem;
}
