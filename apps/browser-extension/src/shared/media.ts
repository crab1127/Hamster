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
  /**
   * 能否入库（迭代 23 / D-078）。
   *
   * AVIF / HEIC 这类服务端没有解码器的图片照常列出（用户能看见就不会以为漏了），
   * 但标成 `false`：入库会被 422 拒掉，界面要禁用勾选并说明原因。
   */
  importable: boolean;
  /**
   * 这条属于哪个页面（规范化后）。网络记录按条目带页面身份，
   * SPA 换路由时只丢对不上的条目，不再整表清空（D-078）。
   */
  pageUrl?: string | null;
}

/**
 * 页面 `performance` 条目里筛出来的一条资源。
 *
 * `initiatorType` 是浏览器给出的「谁发起的」（`video` / `audio` / `img` / `fetch` /
 * `xmlhttprequest` / `css`…）。无后缀的 CDN 媒体只有它和 content-type 能认出来，
 * 所以这里必须一路带到后台，不能像早期那样只留地址与体积（D-074）。
 */
export interface MediaResourceHint {
  url: string;
  size: number | null;
  initiatorType?: string;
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

/** 三路的可信度排序：`merge.ts` 与 `background/network.ts` 共用，避免两处漂移。 */
export const SOURCE_RANK: Record<MediaSource, number> = { dom: 3, network: 2, performance: 1 };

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

/**
 * 能列出来但**入不了库**的图片格式（迭代 23 / D-078）。
 *
 * AVIF / HEIC 现在到处都是（B 站、知乎、小红书），直接丢弃等于让用户以为扩展漏了；
 * 列出来、标「不可入库」、禁用勾选，比静默吞掉诚实。
 */
const UNIMPORTABLE_EXT = /\.(avif|heic|heif)(?:@[^/]*)?$/i;

/** 连显示价值都没有的：矢量图与站点图标，丢弃并计入「不支持格式」。 */
const DROPPED_EXT = /\.(svg|ico)(?:@[^/]*)?$/i;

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
  if (DROPPED_EXT.test(pathname)) {
    return null;
  }
  // AVIF / HEIC 是图片，只是服务端解不了——类型照给，`importable` 另外标。
  if (IMAGE_EXT.test(pathname) || UNIMPORTABLE_EXT.test(pathname)) {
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
  const essence = essenceOf(mime);
  switch (essence) {
    case "application/vnd.apple.mpegurl":
    case "application/x-mpegurl":
    case "application/mpegurl":
    case "application/dash+xml":
      return "video";
    default:
      break;
  }
  // 矢量图与图标没有素材价值，直接丢；AVIF / HEIC 是图片，类型照给（能不能入库另说）。
  if (DROPPED_ESSENCE.has(essence)) {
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

function essenceOf(mime: string): string {
  return mime.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** 矢量图 / 图标：丢弃。 */
const DROPPED_ESSENCE = new Set(["image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"]);

/** 服务端没有解码器的位图：列出来但标不可入库（D-078）。 */
const UNIMPORTABLE_ESSENCE = new Set(["image/avif", "image/heic", "image/heif"]);

/**
 * 能不能入库：AVIF / HEIC 会被服务端 422 拒掉。
 *
 * 两路都要判：URL 后缀（`kindFromUrl` 认得出）与响应头 MIME（无后缀 CDN 只有它）。
 */
export function isUnimportableImage(url: string, mime: string | null): boolean {
  if (mime !== null && UNIMPORTABLE_ESSENCE.has(essenceOf(mime))) {
    return true;
  }
  try {
    return UNIMPORTABLE_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * 类型判定：MIME 优先，其次看 `webRequest` 的请求类型，最后才退回 URL 后缀。
 *
 * 为什么需要中间这一步：CDN 上大量媒体是「无后缀 URL + `application/octet-stream`」
 * （B 站的 m4s、`googlevideo.com/videoplayback`、`/hls/xxx/playlist`），前两步都判不出来，
 * 而 `details.type` 明明是 `media`——浏览器自己知道那是音视频元素在取流（D-074）。
 */
export function kindFromRequest(
  requestType: string,
  mime: string | null,
  url: string,
): MediaKind | null {
  const byMime = kindFromMime(mime);
  if (byMime !== null) {
    return byMime;
  }
  // `<audio>` 元素拿不到 MIME 时也报 media，宁可归成视频（用户能看见、能点采集）。
  if (requestType === "media") {
    return "video";
  }
  if (requestType === "image") {
    return "image";
  }
  return kindFromUrl(url);
}

/** 应用清单常被写成 `/manifest.json`，不能因为含 "manifest" 就当视频。 */
const STREAM_HINT = /m3u8|\.mpd(?:[?#]|$)|dash\+xml|\.ism\/manifest/i;

/** `performance` 里 `initiatorType` 等于这些值时，说明是图片/媒体元素自己取的。 */
const IMAGE_INITIATOR = new Set(["img", "image", "input", "icon", "css"]);
const VIDEO_INITIATOR = new Set(["video"]);
const AUDIO_INITIATOR = new Set(["audio"]);

/**
 * `performance` 条目判类型：后缀 → `initiatorType` → 清单特征。
 *
 * 后缀已经明确「解不了」（avif/svg）或「是分片」（ts/m4s）的，不让 `initiatorType` 翻案。
 */
export function kindFromResource(url: string, initiatorType?: string): MediaKind | null {
  const byUrl = kindFromUrl(url);
  if (byUrl !== null) {
    return byUrl;
  }
  if (isDroppedMediaUrl(url)) {
    return null;
  }
  const initiator = (initiatorType ?? "").trim().toLowerCase();
  if (VIDEO_INITIATOR.has(initiator)) {
    return "video";
  }
  if (AUDIO_INITIATOR.has(initiator)) {
    return "audio";
  }
  if (IMAGE_INITIATOR.has(initiator)) {
    return "image";
  }
  return STREAM_HINT.test(url) ? "video" : null;
}

/** 矢量图 / 图标：连列出都不值得。 */
export function isDroppedMediaUrl(url: string): boolean {
  try {
    return DROPPED_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * HLS `.ts` / DASH `.m4s` 分片——不是素材，是同一个流被切开的块。
 *
 * `manifestSeen` 是「本页出现过 m3u8 / mpd 清单」。**没有清单就不当分片**：
 * `.ts` 也可能是完整的 MPEG-TS 视频，无条件丢弃会整类漏掉（迭代 23 / D-078）。
 */
export function isStreamSegment(url: string, mime: string | null, manifestSeen = false): boolean {
  if (mime?.startsWith("video/mp2t") || mime?.startsWith("audio/mp2t")) {
    return manifestSeen;
  }
  if (!manifestSeen) {
    return false;
  }
  try {
    return SEGMENT_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** 这个地址是不是流清单（m3u8 / mpd）：决定 `.ts` / `.m4s` 要不要当分片。 */
export function isStreamManifest(url: string, mime: string | null): boolean {
  if (mime !== null) {
    const essence = essenceOf(mime);
    if (
      essence === "application/vnd.apple.mpegurl" ||
      essence === "application/x-mpegurl" ||
      essence === "application/mpegurl" ||
      essence === "application/dash+xml"
    ) {
      return true;
    }
  }
  return STREAM_HINT.test(url);
}

/** 形如分片的地址（`.ts` / `.m4s`），但**不判断**它到底是不是分片。 */
export function looksLikeSegment(url: string): boolean {
  try {
    return SEGMENT_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** 侧栏列表的排序方式：默认保持页面顺序（DOM 在前，网络补充追加在后）。 */
export type MediaSort = "default" | "size" | "dimensions" | "duration";

/**
 * 排序。未知值一律垫底：`-1` / `0` 分比任何真实文件都小，
 * 不会出现「一条不知道多大的排在 10MB 视频前面」。
 */
export function sortMedia(items: MediaItem[], sort: MediaSort): MediaItem[] {
  if (sort === "default") {
    return items;
  }
  const score = (item: MediaItem): number => {
    switch (sort) {
      case "size":
        return item.size ?? -1;
      case "dimensions":
        return (item.width ?? 0) * (item.height ?? 0);
      case "duration":
        return item.duration ?? -1;
      default:
        return 0;
    }
  };
  return [...items].sort((a, b) => score(b) - score(a));
}

// ============ 筛选（迭代 23） ============

/** 分辨率档位。按**短边**判定：竖屏 1080×1920 属于 1080p，720×1280 不属于。 */
export type ResolutionFilter = "all" | "720" | "1080" | "2k" | "4k" | "custom";

/** 大小档位（字节）。 */
export type SizeFilter = "all" | "small" | "medium" | "large" | "xl" | "custom";

export type OrientationFilter = "all" | "landscape" | "portrait" | "square";

export interface MediaFilter {
  kind: MediaKind | "all";
  resolution: ResolutionFilter;
  /** 自定义分辨率：短边下限（px）。 */
  minEdge: number;
  size: SizeFilter;
  /** 自定义大小下限（字节）。 */
  minSize: number;
  /** 扩展名筛选，空串 = 全部。 */
  ext: string;
  orientation: OrientationFilter;
  hideTiny: boolean;
}

export const DEFAULT_FILTER: MediaFilter = {
  kind: "all",
  resolution: "all",
  minEdge: 1080,
  size: "all",
  minSize: 1024 * 1024,
  ext: "",
  orientation: "all",
  hideTiny: false,
};

const RESOLUTION_EDGE: Record<"720" | "1080" | "2k" | "4k", number> = {
  "720": 720,
  "1080": 1080,
  "2k": 1440,
  "4k": 2160,
};

const SIZE_STEP: Record<"small" | "medium" | "large" | "xl", [number, number]> = {
  // [下限, 上限)
  small: [0, 100 * 1024],
  medium: [100 * 1024, 1024 * 1024],
  large: [1024 * 1024, 10 * 1024 * 1024],
  xl: [10 * 1024 * 1024, Number.POSITIVE_INFINITY],
};

/** 短边：竖屏按宽算，横屏按高算。只有一边有值时就用那一边。 */
export function shortEdge(item: MediaItem): number | null {
  const edges = [item.width, item.height].filter((value): value is number => value !== null && value > 0);
  return edges.length === 0 ? null : Math.min(...edges);
}

/** 取扩展名：先看 URL 后缀，无后缀的 CDN 退回 MIME 子类型。 */
export function extOf(item: MediaItem): string {
  try {
    const pathname = new URL(item.url).pathname;
    // B 站图床的 `cover.jpg@672w_378h` 也要认出 jpg。
    const match = /\.([a-z0-9]{1,5})(?:@[^/]*)?$/i.exec(pathname);
    if (match) {
      return match[1].toLowerCase();
    }
  } catch {
    // 解析不了就退回 MIME
  }
  if (item.mime) {
    return essenceOf(item.mime).split("/")[1] ?? "";
  }
  return "";
}

/**
 * 一条是否命中筛选。
 *
 * **未知值不丢**：视频常拿不到 `content-length`（Range 请求），尺寸也可能还没回填。
 * 把这些条目静默过滤掉，用户会以为扩展又漏了——宁可留着，角标显示「—」。
 */
export function matchesFilter(item: MediaItem, filter: MediaFilter): boolean {
  if (filter.kind !== "all" && item.kind !== filter.kind) {
    return false;
  }
  if (filter.hideTiny && isTiny(item)) {
    return false;
  }
  if (filter.ext !== "" && extOf(item) !== filter.ext) {
    return false;
  }

  if (filter.orientation !== "all" && item.kind === "image") {
    const width = item.width ?? 0;
    const height = item.height ?? 0;
    // 尺寸未知的方向筛选不参与判断：没数据不该被当成「不符合」。
    if (width > 0 && height > 0) {
      const ratio = width / height;
      if (filter.orientation === "landscape" && ratio <= 1) {
        return false;
      }
      if (filter.orientation === "portrait" && ratio >= 1) {
        return false;
      }
      if (filter.orientation === "square" && Math.abs(ratio - 1) > 0.05) {
        return false;
      }
    }
  }

  if (filter.resolution !== "all") {
    const edge = shortEdge(item);
    const min = filter.resolution === "custom" ? filter.minEdge : RESOLUTION_EDGE[filter.resolution];
    if (edge !== null && edge < min) {
      return false;
    }
  }

  if (filter.size !== "all") {
    const size = item.size;
    if (size !== null) {
      if (filter.size === "custom") {
        if (size < filter.minSize) {
          return false;
        }
      } else {
        const [min, max] = SIZE_STEP[filter.size];
        if (size < min || size >= max) {
          return false;
        }
      }
    }
  }

  return true;
}

export function filterMedia(items: MediaItem[], filter: MediaFilter): MediaItem[] {
  return items.filter((item) => matchesFilter(item, filter));
}

/** 列表里出现过的扩展名（按出现次数倒序），给筛选下拉用。 */
export function listExts(items: MediaItem[]): string[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const ext = extOf(item);
    if (ext !== "") {
      counts.set(ext, (counts.get(ext) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([ext]) => ext);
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
