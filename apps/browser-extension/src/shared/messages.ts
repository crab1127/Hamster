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
  /** 仅 `recentPush`：侧栏批量入库后往 popup 的「最近入库」补一条。 */
  recentItem?: RecentItem;
}
