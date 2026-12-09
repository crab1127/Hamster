import type { SniffKind, SniffedItem } from "./types";

const VIDEO_EXT =
  /\.(flv|m4s|mp4|webm|mkv|ts|mov|avi|mp3|aac|ogg|wav|m3u8)(\?|$)/i;
const VIDEO_PATH = /\/(video|dash|stream|media)\//i;
const BILI = /(bilivideo\.com|bili[a-z]*\.com|upos-|mirror\.bili)/i;
const AUDIO_EXT = /\.(mp3|aac|ogg|wav|m4a)(\?|$)/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|avif)(\?|$|@)/i;

function classify(url: string, hint?: string): SniffKind | null {
  if (hint === "img" || IMAGE_EXT.test(url)) return "img";
  if (hint === "audio" || AUDIO_EXT.test(url) || /\/audio\//i.test(url))
    return "audio";
  if (
    hint === "video" ||
    VIDEO_EXT.test(url) ||
    VIDEO_PATH.test(url) ||
    BILI.test(url)
  ) {
    return "video";
  }
  return null;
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

/** 页内资源嗅探：PerformanceObserver + DOM + fetch/XHR hook。 */
export function startSniffer(onItem: SniffListener): () => void {
  const seen = new Set<string>();
  const cleanups: Array<() => void> = [];

  const push = (rawUrl: string, hint?: string, size = 0) => {
    if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:"))
      return;
    let abs = rawUrl;
    try {
      abs = new URL(rawUrl, location.href).href;
    } catch {
      return;
    }
    if (seen.has(abs)) return;
    const kind = classify(abs, hint);
    if (!kind) return;
    seen.add(abs);
    onItem({
      url: abs,
      kind,
      name: fileName(abs),
      size,
      pageUrl: location.href,
    });
  };

  // DOM 现成媒体
  const scanDom = () => {
    document.querySelectorAll("img").forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src) push(src, "img");
    });
    document.querySelectorAll("video").forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src) push(src, "video");
      if (el.poster) push(el.poster, "img");
    });
    document.querySelectorAll("audio").forEach((el) => {
      const src = el.currentSrc || el.src;
      if (src) push(src, "audio");
    });
    document.querySelectorAll("source").forEach((el) => {
      const src = el.src;
      if (!src) return;
      const type = (el.type || "").toLowerCase();
      if (type.startsWith("video")) push(src, "video");
      else if (type.startsWith("audio")) push(src, "audio");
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
          if (t === "img") push(e.name, "img", e.encodedBodySize || 0);
          else if (t === "video" || t === "audio")
            push(e.name, t, e.encodedBodySize || 0);
          else push(e.name, undefined, e.encodedBodySize || 0);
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
        push(e.name, undefined, e.encodedBodySize || 0);
      }
    } catch {
      // ignore
    }
  }, 3000);
  cleanups.push(() => clearInterval(perfTimer));

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    const href = typeof url === "string" ? url : String(url);
    if (classify(href)) {
      this.addEventListener("loadend", () => {
        push(href, undefined, 0);
      });
    }
    return origOpen.apply(this, [method, url, ...rest] as never);
  };
  cleanups.push(() => {
    XMLHttpRequest.prototype.open = origOpen;
  });

  const origFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (href && classify(href)) {
      return origFetch(input, init).then((res) => {
        push(href, undefined, Number(res.headers.get("content-length") || 0));
        return res;
      });
    }
    return origFetch(input, init);
  };
  cleanups.push(() => {
    window.fetch = origFetch;
  });

  return () => {
    for (const c of cleanups) c();
  };
}
