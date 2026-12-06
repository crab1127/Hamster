import { fileNameOf, mediaId } from "@/shared/media";
import type { MediaItem, MediaResourceHint, MediaSkipped, MediaSniffResult } from "@/shared/media";

/**
 * 页面内 DOM 嗅探。
 *
 * 只读 DOM，不注入任何 UI、不发网络请求：
 * - 图片：`img` 的 currentSrc / srcset（含 `<picture>` 的 source）/ 外层「点开看原图」链接 / 懒加载属性
 * - 视频：`video` 的 currentSrc / src / `<source>`，以及 poster
 * - 音频：`audio` 的 currentSrc / src / `<source>`
 *
 * 同一地址被多个元素引用只保留一条（`kind|url` 去重），尺寸取最大值。
 */

/** 一次最多返回多少条：超大图库页塞 600 条已经够用，再多侧栏也没人翻。 */
const MAX_ITEMS = 600;

/**
 * 服务端有解码器的位图格式（`assets/import.rs::detect_image`）。
 *
 * B 站图床把裁剪参数写在扩展名后面：`cover.jpg@672w_378h_1c_!web-home-common-cover`。
 * 这类 URL 不以图片扩展名结尾，但内容仍是可解码的 JPEG，必须放行。
 */
const IMPORTABLE_IMAGE = /\.(jpe?g|png|webp|gif|bmp|tiff?)(?:@[^/]*)?$/i;

/** 明确入库不了的：没有解码器（svg/avif/ico/heic），列出来只是浪费用户一次点击。 */
const REJECTED_IMAGE = /\.(svg|avif|ico|heic|heif)(?:@[^/]*)?$/i;

/** `<source type>` 明确声明为不可入库格式的，即使 URL 后缀不可信也要跳过。 */
const REJECTED_SOURCE_TYPES = new Set([
  "image/avif",
  "image/svg+xml",
  "image/x-icon",
  "image/heic",
  "image/heif",
]);

/** 懒加载站点的真实地址常放这几个属性里。 */
const LAZY_ATTRS = ["data-src", "data-original", "data-lazy-src", "data-url"] as const;

type SkipKey = keyof MediaSkipped;
type Resolved = { url: string } | { skip: SkipKey };

/**
 * 把元素上的地址解析成绝对 http(s) URL。
 *
 * `checkImage` 时按后缀剔除服务端解不了的格式；后缀不可信的站点（CDN 无扩展名）
 * 仍然放行——真正的判定在服务端解析魔数，这里只是提前止损。
 */
function resolveUrl(raw: string | null | undefined, checkImage = false): Resolved {
  const value = raw?.trim();
  if (!value) {
    return { skip: "other" };
  }
  if (value.startsWith("blob:")) {
    return { skip: "inline" };
  }
  if (value.startsWith("data:")) {
    return { skip: "other" };
  }

  let parsed: URL;
  try {
    parsed = new URL(value, document.baseURI);
  } catch {
    return { skip: "other" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { skip: "other" };
  }
  if (checkImage && REJECTED_IMAGE.test(parsed.pathname)) {
    return { skip: "unsupported" };
  }
  return { url: parsed.href };
}

interface SrcsetCandidate {
  url: string;
  /** 宽度描述符按像素算，密度描述符按倍数算；前者更可信，所以放大 1000 倍参与比较。 */
  weight: number;
  /** 只有 `w` 描述符才给得出真实像素宽度（`x` 只说明密度）。 */
  width: number | null;
  /** AVIF / SVG 之类服务端解不了的候选，挑原图时必须跳过。 */
  rejected: boolean;
}

interface SrcsetGroup {
  srcset: string | null | undefined;
  /** 这一组来自哪个 `<source type="...">`，用于提前剔除 AVIF 等格式。 */
  types?: string[];
}

function parseSrcset(group: SrcsetGroup): SrcsetCandidate[] {
  if (!group.srcset) {
    return [];
  }

  const types = (group.types ?? []).map((type) => type.trim().toLowerCase());
  const typeRejected = types.some((type) => REJECTED_SOURCE_TYPES.has(type));
  const candidates: SrcsetCandidate[] = [];
  for (const raw of group.srcset.split(",")) {
    const part = raw.trim();
    if (!part || part.startsWith("data:")) {
      continue;
    }

    const space = part.search(/\s/);
    const url = (space === -1 ? part : part.slice(0, space)).trim();
    if (!url || url.startsWith("data:")) {
      continue;
    }

    let rejected = typeRejected;
    try {
      rejected ||= REJECTED_IMAGE.test(new URL(url, document.baseURI).pathname);
    } catch {
      // 解析失败的地址留给下面的 resolveUrl 统一跳过。
    }

    const descriptor = space === -1 ? "" : part.slice(space).trim();
    const width = /^(\d+(?:\.\d+)?)w$/i.exec(descriptor);
    const density = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor);
    candidates.push({
      url,
      weight: width ? Number(width[1]) * 1000 : density ? Number(density[1]) : 1,
      width: width ? Math.round(Number(width[1])) : null,
      rejected,
    });
  }
  return candidates;
}

/**
 * 从多组 srcset 里挑最大的**可入库**候选。
 *
 * `<picture>` 的分支通常只是格式不同、内容一样；浏览器（Chrome / Edge）会把
 * `<source type="image/avif">` 排在前面并实际加载它，但服务端解不了 AVIF。
 * 这里不能跟着 `currentSrc` 走，必须往后找 WebP / JPEG 分支。
 */
function bestOfSrcset(...groups: SrcsetGroup[]): SrcsetCandidate | null {
  let best: SrcsetCandidate | null = null;
  for (const group of groups) {
    for (const candidate of parseSrcset(group)) {
      if (candidate.rejected) {
        continue;
      }
      if (!best || candidate.weight > best.weight) {
        best = candidate;
      }
    }
  }
  return best;
}

/** `<picture>` 的每个 source 单独成组，避免把 AVIF 的 type 误扣到 WebP 上。 */
function pictureSources(img: HTMLImageElement): SrcsetGroup[] {
  const picture = img.closest("picture");
  if (!picture) {
    return [];
  }
  return [...picture.querySelectorAll("source[srcset]")].map((source) => ({
    srcset: source.getAttribute("srcset"),
    types: [source.getAttribute("type") ?? ""],
  }));
}

/**
 * 缩略图网格的常见写法：`<a href="原图.jpg"><img src="缩略图.jpg"></a>`。
 * 只有链接本身指向图片文件才算原图；链到详情页的一律忽略。
 */
function anchorImageHref(img: HTMLImageElement): string | null {
  const href = img.closest("a[href]")?.getAttribute("href");
  if (!href) {
    return null;
  }
  try {
    const url = new URL(href, document.baseURI);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return IMPORTABLE_IMAGE.test(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}

function lazySource(img: HTMLImageElement): string | null {
  for (const attr of LAZY_ATTRS) {
    const value = img.getAttribute(attr);
    if (value) {
      return value;
    }
  }
  return null;
}

function firstSourceSrc(media: HTMLMediaElement): string | null {
  const source = media.querySelector("source[src]");
  return source?.getAttribute("src") ?? null;
}

/** 已加载就读 intrinsic 尺寸，没加载完（0）才退回布局尺寸。 */
function measure(element: Element, realWidth: number, realHeight: number): [number | null, number | null] {
  const rect = element.getBoundingClientRect();
  const width = realWidth > 0 ? realWidth : Math.round(rect.width) || null;
  const height = realHeight > 0 ? realHeight : Math.round(rect.height) || null;
  return [width, height];
}

/** 优先用已加载的 intrinsic 尺寸算宽高比，没加载完就用布局尺寸凑。 */
function aspectRatio(img: HTMLImageElement): number | null {
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    return img.naturalHeight / img.naturalWidth;
  }
  const rect = img.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect.height / rect.width : null;
}

/**
 * 图片尺寸只在「入库地址就是当前显示的那张图」时才可信：
 * - 懒加载占位图是 1×1，拿它的 naturalWidth 会把真图误判成小图；
 * - srcset 挑的原图比页面上显示的大，布局尺寸不是它的真实尺寸。
 * 后两种情况改成「能算就算，算不出留空」，让侧栏显示未知而不是撒谎。
 */
function readImage(img: HTMLImageElement, skipped: MediaSkipped): MediaItem | null {
  // 懒加载占位图（1×1 gif / 透明图）的 currentSrc 是假的，此时才去读 data-src。
  const lazy = img.naturalWidth <= 1;
  const rawSrc = img.getAttribute("src");
  const displayedSrc = img.currentSrc || img.src;
  const displayed = resolveUrl(displayedSrc, true);
  // 预览用原地址：AVIF 虽然不能入库，浏览器能显示，侧栏缩略图不该跟着变空。
  const preview = resolveUrl(displayedSrc);
  const displayedUrl = "url" in preview ? preview.url : null;
  const lazyResolved = lazy ? resolveUrl(lazySource(img), true) : null;
  const srcResolved = resolveUrl(rawSrc, true);

  // B 站首页的 `<picture>` 把 AVIF 放第一，currentSrc 也指向它；服务端解不了，
  // 这时退回 `img[src]` 指向的 JPEG / WebP，而不是把整张封面丢掉。
  const fallbackSrcUrl =
    "skip" in displayed && displayed.skip === "unsupported" && "url" in srcResolved
      ? srcResolved.url
      : null;

  const srcset = bestOfSrcset(
    { srcset: img.getAttribute("srcset") },
    ...pictureSources(img),
    { srcset: lazy ? img.getAttribute("data-srcset") : null },
  );

  // 优先级：外层原图链接 → srcset 最大候选 → 懒加载真实地址 → img[src] 兜底 → 当前显示的那张。
  const candidates: { raw: string | null | undefined; width: number | null }[] = [
    { raw: anchorImageHref(img), width: null },
    { raw: srcset?.url, width: srcset?.width ?? null },
    { raw: lazy ? lazySource(img) : null, width: null },
    { raw: fallbackSrcUrl, width: null },
    { raw: displayedSrc, width: null },
  ];

  let target: string | null = null;
  let targetWidth: number | null = null;
  for (const candidate of candidates) {
    const resolved = resolveUrl(candidate.raw, true);
    if ("url" in resolved) {
      target = resolved.url;
      targetWidth = candidate.width;
      break;
    }
  }

  if (target === null) {
    const reason = "skip" in displayed ? displayed.skip : "other";
    skipped[reason] += 1;
    return null;
  }

  let width: number | null = null;
  let height: number | null = null;
  if (targetWidth !== null) {
    // srcset 的 `w` 描述符才是文件真实像素宽度。
    // 注意 `naturalWidth` 在 srcset 场景下是按 sizes 折算后的 CSS 像素（1600w 可能报 749），
    // 只能用来算宽高比，不能当尺寸显示。
    const ratio = aspectRatio(img);
    width = targetWidth;
    height = ratio === null ? null : Math.round(targetWidth * ratio);
  } else if (target === displayedUrl || (fallbackSrcUrl !== null && target === fallbackSrcUrl)) {
    // 没有 srcset 描述符：naturalWidth 就是文件尺寸；没加载完（0）就退回布局尺寸。
    // currentSrc 是 AVIF 时，naturalWidth 描述的仍是同一张封面，可以照用。
    [width, height] = measure(img, img.naturalWidth, img.naturalHeight);
  }

  const thumbnail = lazyResolved && "url" in lazyResolved ? lazyResolved.url : displayedUrl;

  return {
    id: mediaId("image", target),
    kind: "image",
    url: target,
    thumbnailUrl: thumbnail && thumbnail !== target ? thumbnail : null,
    posterUrl: null,
    label: img.alt.trim() || img.title.trim() || fileNameOf(target),
    width,
    height,
    duration: null,
    size: null,
    // 内容脚本拿不到响应头，MIME 只能留给网络嗅探补。
    mime: null,
    source: "dom",
  };
}

function readVideo(video: HTMLVideoElement, skipped: MediaSkipped): MediaItem | null {
  const resolved = resolveUrl(video.currentSrc || video.src || firstSourceSrc(video));
  if (!("url" in resolved)) {
    skipped[resolved.skip] += 1;
    return null;
  }

  const poster = resolveUrl(video.poster, true);
  const [width, height] = measure(video, video.videoWidth, video.videoHeight);

  return {
    id: mediaId("video", resolved.url),
    kind: "video",
    url: resolved.url,
    thumbnailUrl: null,
    posterUrl: "url" in poster ? poster.url : null,
    label:
      video.title.trim() ||
      (video.getAttribute("aria-label") ?? "").trim() ||
      fileNameOf(resolved.url),
    width,
    height,
    duration: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : null,
    size: null,
    // 内容脚本拿不到响应头，MIME 只能留给网络嗅探补。
    mime: null,
    source: "dom",
  };
}

function readAudio(audio: HTMLAudioElement, skipped: MediaSkipped): MediaItem | null {
  const resolved = resolveUrl(audio.currentSrc || audio.src || firstSourceSrc(audio));
  if (!("url" in resolved)) {
    skipped[resolved.skip] += 1;
    return null;
  }

  return {
    id: mediaId("audio", resolved.url),
    kind: "audio",
    url: resolved.url,
    thumbnailUrl: null,
    posterUrl: null,
    label:
      audio.title.trim() ||
      (audio.getAttribute("aria-label") ?? "").trim() ||
      fileNameOf(resolved.url),
    width: null,
    height: null,
    duration: Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration) : null,
    size: null,
    // 内容脚本拿不到响应头，MIME 只能留给网络嗅探补。
    mime: null,
    source: "dom",
  };
}

/** 同一地址被多处引用：保留信息最全的那份，尺寸/时长取最大值。 */
function mergeItems(existing: MediaItem, incoming: MediaItem): MediaItem {
  const widest = Math.max(existing.width ?? 0, incoming.width ?? 0);
  const tallest = Math.max(existing.height ?? 0, incoming.height ?? 0);
  return {
    ...existing,
    width: widest > 0 ? widest : null,
    height: tallest > 0 ? tallest : null,
    duration:
      existing.duration === null && incoming.duration === null
        ? null
        : Math.max(existing.duration ?? 0, incoming.duration ?? 0),
    posterUrl: existing.posterUrl ?? incoming.posterUrl,
    thumbnailUrl: existing.thumbnailUrl ?? incoming.thumbnailUrl,
    label: existing.label || incoming.label,
  };
}

function readElement(element: Element, skipped: MediaSkipped): MediaItem | null {
  if (element instanceof HTMLImageElement) {
    return readImage(element, skipped);
  }
  if (element instanceof HTMLVideoElement) {
    return readVideo(element, skipped);
  }
  if (element instanceof HTMLAudioElement) {
    return readAudio(element, skipped);
  }
  return null;
}

/**
 * `performance` 里的资源条目。
 *
 * 为什么要它：`webRequest` 只能观察**监听器注册之后**的请求，而 service worker
 * 会被回收、页面可能早已加载完；另外 Service Worker 命中缓存时请求根本不上网络。
 * 这份条目是浏览器自己记的账，两道盲区都能补上。
 *
 * 只按后缀粗筛（`performance` 里没有 MIME），真正的类型判定交给合并环节；
 * 拿不到体积就留空——跨源资源没有 `Timing-Allow-Origin` 时三个 size 字段都是 0。
 */
const RESOURCE_MEDIA_EXT =
  /\.(jpe?g|png|webp|gif|bmp|tiff?|mp4|m4v|webm|mov|mkv|m3u8|mpd|mp3|m4a|aac|wav|ogg|oga|flac|opus)(?:@[^/]*)?$/i;

/** 一页最多带 300 条出去：再多也没人看，消息体还白白变大。 */
const MAX_RESOURCES = 300;

function collectResources(): MediaResourceHint[] {
  const out: MediaResourceHint[] = [];
  let entries: PerformanceEntry[];
  try {
    entries = performance.getEntriesByType("resource");
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (out.length >= MAX_RESOURCES) {
      break;
    }
    const url = entry.name;
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      continue;
    }
    let pathname: string;
    try {
      pathname = new URL(url).pathname;
    } catch {
      continue;
    }
    if (!RESOURCE_MEDIA_EXT.test(pathname)) {
      continue;
    }
    const size = (entry as PerformanceResourceTiming).transferSize || 0;
    out.push({ url, size: size > 0 ? size : null });
  }
  return out;
}

export function sniffPage(): MediaSniffResult {
  const skipped: MediaSkipped = { inline: 0, unsupported: 0, other: 0 };
  const byId = new Map<string, MediaItem>();
  let truncated = false;

  // 按文档顺序走：侧栏列表的排序就是页面从上到下的阅读顺序，用户最容易对照。
  const elements = document.querySelectorAll("img, video, audio");
  for (const element of elements) {
    if (byId.size >= MAX_ITEMS) {
      truncated = true;
      break;
    }
    const item = readElement(element, skipped);
    if (item === null) {
      continue;
    }
    const existing = byId.get(item.id);
    byId.set(item.id, existing ? mergeItems(existing, item) : item);
  }

  return {
    pageUrl: location.href,
    pageTitle: document.title,
    items: [...byId.values()],
    resources: collectResources(),
    skipped,
    truncated,
    scannedAt: Date.now(),
  };
}
