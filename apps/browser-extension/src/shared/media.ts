/**
 * 侧栏里的一条素材。
 *
 * 由内容脚本（DOM 嗅探，批次 3）与网络嗅探（批次 4）共同产出，所以类型放在 shared：
 * 内容脚本、侧栏 UI、后续的入库状态机都按同一份定义走，避免两边字段漂移。
 */
export type MediaKind = "image" | "video" | "audio";

/**
 * 这条记录是从哪发现的：
 * - `dom`：页面里的 `img` / `video` / `audio` 元素（最可信，有 alt / 尺寸）
 * - `network`：`webRequest` 观察到的响应（能拿到大小，覆盖 XHR / 懒加载 / 播放器）
 * - `performance`：页面 `performance` 条目（补 webRequest 装之前的历史请求与缓存命中）
 */
export type MediaSource = "dom" | "network" | "performance";

export interface MediaItem {
  /** 稳定标识 `kind|url`：同一条资源被多处引用时只保留一条，后续入库状态也按它记。 */
  id: string;
  kind: MediaKind;
  /** 真正要入库的地址。图片优先原图，而不是页面上显示的那张缩略图。 */
  url: string;
  /** 面板里显示用的图；与 `url` 不同时才有值（原图巨大 / 防盗链时用它兜底）。 */
  thumbnailUrl: string | null;
  /** 视频、音频的封面。 */
  posterUrl: string | null;
  /** alt / title / 文件名，给用户认人用。 */
  label: string;
  width: number | null;
  height: number | null;
  /** 时长（秒），只有音视频有。 */
  duration: number | null;
  /** 文件大小：DOM 拿不到，等网络嗅探的 content-length。 */
  size: number | null;
  /** 响应头里的 content-type（去掉 charset），只有网络嗅探有；批次 5 据它决定走 import 还是 collect。 */
  mime: string | null;
  source: MediaSource;
}

/** 页面 `performance` 条目里筛出来的一条资源：只有地址与体积，类型靠扩展名猜。 */
export interface MediaResourceHint {
  url: string;
  size: number | null;
}

/** 后台按标签页攒的网络嗅探结果。 */
export interface NetworkSnapshot {
  tabId: number;
  items: MediaItem[];
  /** 该标签页命中的请求超过上限，只留了前面的一部分。 */
  truncated: boolean;
  /** 被忽略的流分片数（HLS `.ts` / DASH `.m4s`），不列出来但要让用户知道。 */
  segments: number;
  /** 最后一条记录的时间戳（ms），0 表示这一页还没观察到任何请求。 */
  updatedAt: number;
}

/** 被跳过的资源计数：不是「嗅探失败」，而是「知道有，但收不进来」。 */
export interface MediaSkipped {
  /** `blob:` 等页面内联流（MSE / 播放器自己拼的流），服务端拿不到地址。 */
  inline: number;
  /** svg / avif / ico 等没有解码器、不该当素材入库的格式。 */
  unsupported: number;
  /** 其它：`data:`、相对地址解析失败、空 src。 */
  other: number;
}

export interface MediaSniffResult {
  pageUrl: string;
  pageTitle: string;
  items: MediaItem[];
  /** `performance` 里按扩展名筛出来的资源，交给侧栏与网络结果一起合并。 */
  resources: MediaResourceHint[];
  skipped: MediaSkipped;
  /** 元素数超过上限，只返回了前一部分。 */
  truncated: boolean;
  /** 嗅探完成的时间戳（ms）。 */
  scannedAt: number;
}

/** 小于这个边长的图片按图标 / 占位图 / 追踪像素处理，默认不隐藏但要能一键过滤。 */
export const TINY_EDGE = 64;

export function mediaId(kind: MediaKind, url: string): string {
  return `${kind}|${url}`;
}

/**
 * 合并前提到的 URL 规范化：去掉 fragment，保留 query。
 *
 * 同一个文件常被 `#t=3`（播放进度）、`#page` 之类标记成不同地址，
 * 不归一化就会被当成两条。query 必须保留——很多 CDN 用 `?w=1600` 区分尺寸，
 * 那是不同的文件（D-068）。
 */
export function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

/**
 * 服务端有解码器的图片格式（`assets/import.rs::detect_image`），与 `content/sniff.ts` 同源。
 *
 * 后缀允许再跟一段 `@...`（B 站图床的裁剪标记，如 `cover.jpg@672w_378h_1c_!web-home-common-cover`）。
 * 这种 URL 没有“以图片扩展名结尾”，但内容确实是可解码的 JPEG。
 */
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|tiff?)(?:@[^/]*)?$/i;

/** 明确不入库的：没有解码器，或本身是矢量 / 图标（D-068）。 */
const REJECTED_EXT = /\.(svg|avif|ico|heic|heif)(?:@[^/]*)?$/i;

/** 常见音视频后缀：网络嗅探拿不到 content-type 时靠它兜底。 */
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|avi|flv|mpe?g|m3u8|mpd)$/i;
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus|weba)$/i;

/** HLS / DASH 的分片：一页能拉几百个，单独列出来只会把列表淹没。 */
const SEGMENT_EXT = /\.(ts|m4s)$/i;

/** 按 URL 后缀猜类型；判不出返回 null（正文、JSON、字体都会被丢掉）。 */
export function kindFromUrl(url: string): MediaKind | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  if (REJECTED_EXT.test(pathname)) {
    return null;
  }
  if (IMAGE_EXT.test(pathname)) {
    return "image";
  }
  if (VIDEO_EXT.test(pathname)) {
    return "video";
  }
  if (AUDIO_EXT.test(pathname)) {
    return "audio";
  }
  return null;
}

/**
 * 按响应头 `content-type` 判类型。
 *
 * HLS / DASH 的清单文件 MIME 既不是 `video/*` 也不是音频，但它们指向的就是视频，
 * 必须归到 video，否则整页采集入口会漏掉（`application/vnd.apple.mpegurl` 等）。
 */
export function kindFromMime(mime: string | null): MediaKind | null {
  if (!mime) {
    return null;
  }
  const essence = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (essence) {
    case "application/vnd.apple.mpegurl":
    case "application/x-mpegurl":
    case "application/mpegurl":
    case "application/dash+xml":
      return "video";
    default:
      break;
  }
  if (essence === "image/svg+xml" || essence === "image/avif" || essence === "image/x-icon") {
    return null;
  }
  if (essence.startsWith("image/")) {
    return "image";
  }
  if (essence.startsWith("video/")) {
    return "video";
  }
  if (essence.startsWith("audio/")) {
    return "audio";
  }
  return null;
}

/** HLS `.ts` / DASH `.m4s` 分片——不是素材，是同一个流被切开的块。 */
export function isStreamSegment(url: string, mime: string | null): boolean {
  if (mime?.startsWith("video/mp2t") || mime?.startsWith("audio/mp2t")) {
    return true;
  }
  try {
    return SEGMENT_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** 侧栏列表的排序方式：默认保持页面顺序（DOM 在前，网络补充追加在后）。 */
export type MediaSort = "default" | "size" | "dimensions";

/**
 * 排序。未知值一律垫底：`-1` / `0` 分比任何真实文件都小，
 * 不会出现「一条不知道多大的排在 10MB 视频前面」。
 */
export function sortMedia(items: MediaItem[], sort: MediaSort): MediaItem[] {
  if (sort === "default") {
    return items;
  }
  const score = (item: MediaItem): number =>
    sort === "size" ? (item.size ?? -1) : (item.width ?? 0) * (item.height ?? 0);
  return [...items].sort((a, b) => score(b) - score(a));
}

export function isTiny(item: MediaItem, edge = TINY_EDGE): boolean {
  if (item.kind !== "image") {
    return false;
  }
  const width = item.width ?? 0;
  const height = item.height ?? 0;
  // 尺寸未知（懒加载没触发、naturalWidth 还是 0）时不算小图，宁可多显示也不要误藏。
  if (width === 0 && height === 0) {
    return false;
  }
  return Math.max(width, height) < edge;
}

export function kindLabel(kind: MediaKind): string {
  return kind === "image" ? "图片" : kind === "video" ? "视频" : "音频";
}

/** `1920×1080 · 2:13`：尺寸未知就只回时长，都没有返回 null。 */
export function formatDimensions(item: MediaItem): string | null {
  const size = item.width !== null && item.height !== null ? `${item.width}×${item.height}` : null;
  const duration = item.duration !== null ? formatDuration(item.duration) : null;
  if (size && duration) {
    return `${size} · ${duration}`;
  }
  return size ?? duration;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes > 0 ? `${minutes}:${String(rest).padStart(2, "0")}` : `${rest}s`;
}

/** 未知大小返回 null，界面用 `—` 之类的占位，不要编一个 0 B。 */
export function formatBytes(size: number | null): string | null {
  if (size === null || !Number.isFinite(size) || size < 0) {
    return null;
  }
  if (size < 1024) {
    return `${size} B`;
  }
  const units = ["KB", "MB", "GB"] as const;
  let value = size / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** URL 末段当标题兜底：`/img/cover@2x.jpg?x=1` → `cover@2x.jpg`。 */
export function fileNameOf(url: string): string {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    const last = segments.at(-1);
    return last ? decodeURIComponent(last) : new URL(url).hostname;
  } catch {
    return url;
  }
}

/** 一行元信息：尺寸 · 大小 · 域名（缺的自动跳过）。 */
export function describeItem(item: MediaItem): string {
  return [formatDimensions(item), formatBytes(item.size), hostOf(item.url)]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

/** 被跳过的说明文案；全 0 返回 null。 */
export function describeSkipped(skipped: MediaSkipped): string | null {
  const parts: string[] = [];
  if (skipped.inline > 0) {
    parts.push(`${skipped.inline} 个内联流`);
  }
  if (skipped.unsupported > 0) {
    parts.push(`${skipped.unsupported} 个不支持格式`);
  }
  if (skipped.other > 0) {
    parts.push(`${skipped.other} 个无法解析`);
  }
  return parts.length > 0 ? `已忽略 ${parts.join("、")}` : null;
}
