/**
 * 扩展内部的消息协议。
 *
 * 分工：
 * - popup / 侧栏 → service worker：查本地服务端状态（sw 有 host_permissions，能直连 127.0.0.1）、
 *   取当前标签页的网络嗅探结果（webRequest 只在 sw 里有）、**所有入库请求**（批次 5）
 * - popup → content script：让当前页面统计一遍自己的图片/视频数量
 * - 侧栏 → content script：嗅探当前页的全部素材（DOM 嗅探，批次 3）
 * - 右键菜单（background）→ 侧栏：单张收藏后的进度广播
 *
 * 所有消息都带 `mediaforge:` 前缀，避免和页面上其它脚本的消息撞车。
 * 网络请求一律走 service worker：扩展页面（popup / 侧栏）没有服务端源的 host 权限，
 * 而 sw 的 fetch 不受 CORS 限制（D-064）。
 */
import type { MediaSniffResult, NetworkSnapshot } from "./media";

export const MESSAGE = {
  health: "mediaforge:health",
  pageMedia: "mediaforge:page-media",
  sniff: "mediaforge:sniff",
  network: "mediaforge:network",
  importUrl: "mediaforge:import-url",
  collectCreate: "mediaforge:collect-create",
  collectList: "mediaforge:collect-list",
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

/** `POST /api/collect/tasks` 请求体，只用到契约 `CreateDownloadRequest` 的这几个字段。 */
export interface CollectCreateRequest {
  url: string;
  title?: string;
  thumbnail_url?: string;
  quality?: string;
}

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

/** popup 的「最近入库」：右键单张收藏与侧栏批量入库共用一份记录。 */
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
  /** 仅 `importUrl`。 */
  import?: ImportUrlRequest;
  /**
   * 仅 `importUrl`：浏览器实际加载的地址（B 站首页是 AVIF），与入库地址不同。
   * 请求头挂在这个地址上，不能拿入库地址去查。
   */
  requestUrl?: string;
  /** 仅 `collectCreate`。 */
  collect?: CollectCreateRequest;
  /** 仅 `captureScroll`：目标滚动位置（CSS 像素）。 */
  top?: number;
  /** 仅 `recentPush`：侧栏批量入库后往 popup 的「最近入库」补一条。 */
  recentItem?: RecentItem;
}
