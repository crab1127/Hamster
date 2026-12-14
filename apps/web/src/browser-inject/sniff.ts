import type { SniffKind, SniffedItem } from "./types";

/** 只认路径后缀，不看域名。`@` 兼容图床缩放参数（如 `foo.jpg@720w`）。 */
const IMAGE_EXT =
  /\.(jpe?g|png|gif|webp|bmp|avif|heic|heif|ico|svg|tga|dds|hdr|exr|qoi)(\?|$|@)/i;
const VIDEO_EXT =
  /\.(mp4|webm|mkv|mov|avi|m4v|flv|m4s|ts|m3u8|mpd|3gp|ogv|asf|m2ts|mts|vob|f4v|wmv|mpe?g)(\?|$)/i;
const AUDIO_EXT =
  /\.(mp3|m4a|aac|flac|wav|opus|ogg|wma|aiff?|ac3|weba|oga|midi?)(\?|$)/i;

function pathOf(url: string): string {
  try {
    return new URL(url, location.href).pathname;
  } catch {
    return url.split(/[?#]/)[0] || url;
  }
}

/** 后缀 → 类型；认不出来返回 null。 */
function kindFromExt(url: string): SniffKind | null {
  const path = pathOf(url);
  if (IMAGE_EXT.test(path) || IMAGE_EXT.test(url)) return "img";
  if (AUDIO_EXT.test(path)) return "audio";
  if (VIDEO_EXT.test(path)) return "video";
  return null;
}

/** Content-Type / MIME → 类型。 */
function kindFromMime(raw: string | null | undefined): SniffKind | null {
  if (!raw) return null;
  const mime = raw.split(";")[0]?.trim().toLowerCase() || "";
  if (!mime) return null;
  if (mime.startsWith("image/")) return "img";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  // HLS / DASH 清单
  if (
    mime === "application/vnd.apple.mpegurl" ||
    mime === "application/x-mpegurl" ||
    mime === "application/dash+xml"
  ) {
    return "video";
  }
  return null;
}

/**
 * 分类：Content-Type → 元素提示 → 后缀。
 * 不看域名、不看路径关键词（避免 bilibili.com 追踪链被当成视频）。
 */
function classify(
  url: string,
  opts?: { hint?: string; contentType?: string | null },
): SniffKind | null {
  const fromMime = kindFromMime(opts?.contentType);
  if (fromMime) return fromMime;

  const hint = opts?.hint?.toLowerCase();
  if (hint === "img" || hint === "image") return "img";
  if (hint === "audio") return "audio";
  if (hint === "video") return "video";

  return kindFromExt(url);
}

function fileName(url: string): string {
  try {
    const path = new URL(url, location.href).pathname;
    const seg = decodeURIComponent(path.split("/").pop() || "");
    return seg || url.slice(0, 48);
  } catch {
    return url.slice(0, 48);
  }
}

export type SniffListener = (item: SniffedItem) => void;

/** 页内资源嗅探：PerformanceObserver + DOM + fetch/XHR（用 Content-Type）。 */
export function startSniffer(onItem: SniffListener): () => void {
  const seen = new Set<string>();
  const cleanups: Array<() => void> = [];

  const push = (
    rawUrl: string,
    opts?: { hint?: string; contentType?: string | null; size?: number },
  ) => {
    if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:"))
      return;
    let abs = rawUrl;
    try {
      abs = new URL(rawUrl, location.href).href;
    } catch {
      return;
    }
    if (seen.has(abs)) return;
    const kind = classify(abs, {
      hint: opts?.hint,
      contentType: opts?.contentType,
    });
    if (!kind) return;
    seen.add(abs);
    onItem({
      url: abs,
      kind,
      name: fileName(abs),
      size: opts?.size ?? 0,
      pageUrl: location.href,
    });
  };

  // DOM：标签本身就是类型信号（不是域名猜测）。
  const scanDom = () => {
    document.querySelectorAll("img").forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src) push(src, { hint: "img" });
    });
    document.querySelectorAll("video").forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src) push(src, { hint: "video" });
      if (el.poster) push(el.poster, { hint: "img" });
    });
    document.querySelectorAll("audio").forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src) push(src, { hint: "audio" });
    });
    document.querySelectorAll("source").forEach((el) => {
      const src = el.src;
      if (!src) return;
      const type = (el.type || "").trim();
      if (type) push(src, { contentType: type });
      else push(src);
    });
  };

  scanDom();
  const domTimer = window.setInterval(scanDom, 4000);
  cleanups.push(() => clearInterval(domTimer));

  if (typeof PerformanceObserver !== "undefined") {
    try {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const e = entry as PerformanceResourceTiming;
          const t = e.initiatorType;
          const size = e.encodedBodySize || 0;
          // initiatorType 是浏览器加载角色，等同于类型提示；其余只靠后缀。
          if (t === "img") push(e.name, { hint: "img", size });
          else if (t === "video") push(e.name, { hint: "video", size });
          else if (t === "audio") push(e.name, { hint: "audio", size });
          else push(e.name, { size });
        }
      });
      obs.observe({ type: "resource", buffered: true });
      cleanups.push(() => obs.disconnect());
    } catch {
      // ignore
    }
  }

  const perfTimer = window.setInterval(() => {
    try {
      for (const entry of performance.getEntriesByType("resource")) {
        const e = entry as PerformanceResourceTiming;
        push(e.name, { size: e.encodedBodySize || 0 });
      }
    } catch {
      // ignore
    }
  }, 3000);
  cleanups.push(() => clearInterval(perfTimer));

  // XHR：等响应头，用 Content-Type 判定（无后缀的直链也能进）。
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    (this as XMLHttpRequest & { __hdmUrl?: string }).__hdmUrl =
      typeof url === "string" ? url : String(url);
    return origOpen.apply(this, [method, url, ...rest] as never);
  };
  XMLHttpRequest.prototype.send = function (
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    this.addEventListener("loadend", () => {
      const href = (this as XMLHttpRequest & { __hdmUrl?: string }).__hdmUrl;
      if (!href) return;
      const ct = this.getResponseHeader("content-type");
      const size = Number(this.getResponseHeader("content-length") || 0);
      push(href, { contentType: ct, size });
    });
    return origSend.call(this, body);
  };
  cleanups.push(() => {
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
  });

  const origFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    return origFetch(input, init).then((res) => {
      if (href) {
        push(href, {
          contentType: res.headers.get("content-type"),
          size: Number(res.headers.get("content-length") || 0),
        });
      }
      return res;
    });
  };
  cleanups.push(() => {
    window.fetch = origFetch;
  });

  return () => {
    for (const c of cleanups) c();
  };
}
