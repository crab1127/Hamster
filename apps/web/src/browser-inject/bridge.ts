import { defaultLiveSelector, isLiveProbe, liveTaskRequest } from "@/api/liveTask";
import type { CreateTaskRequest } from "@/api/types";
import type { ProbeFormatView, ProbeResultView } from "./types";

/** 当前页面可读的 Cookie（HttpOnly 之外的登录态 / 防盗链用）。 */
export function currentCookie(): string | undefined {
  const raw = typeof document !== "undefined" ? document.cookie.trim() : "";
  return raw === "" ? undefined : raw;
}

/** 给建任务请求补上页面 Cookie（种子 / 截图用不到，跳过）。 */
export function withPageCookie(
  request: CreateTaskRequest,
  cookie: string | undefined,
): CreateTaskRequest {
  if (!cookie) return request;
  if (request.kind === "torrent" || request.kind === "screenshot") return request;
  return { ...request, selection: { ...request.selection, cookie } } as CreateTaskRequest;
}

/** 向主窗 emit Tauri 事件。 */
export function emit(name: string, payload: unknown) {
  try {
    window.__TAURI__?.event?.emit?.(name, payload);
  } catch {
    // ignore
  }
}

export function formatSize(n: number): string {
  if (!n || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "";
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

interface DroppedTarget {
  url: string;
  /** 拖拽来源本身是 `<img>`（地址没扩展名时也能确认是图片）。 */
  fromImage: boolean;
}

function toHttpUrl(raw: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * 读取拖放 / 剪贴板里的目标地址。
 * 先看 `text/html`（拖网页图片 / 链接时带 HTML 片段，能拿到 `img[src]` / `a[href]`），
 * 再退回 `text/uri-list` / `text/plain`。
 */
export function readDroppedTarget(
  data: DataTransfer | { getData: (type: string) => string },
): DroppedTarget | null {
  const html = data.getData("text/html");
  if (html) {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const imgSrc = doc.querySelector("img[src]")?.getAttribute("src")?.trim() ?? "";
      const fromImg = toHttpUrl(imgSrc);
      if (fromImg) return { url: fromImg, fromImage: true };
      const href = doc.querySelector("a[href]")?.getAttribute("href")?.trim() ?? "";
      const fromLink = toHttpUrl(href);
      if (fromLink) return { url: fromLink, fromImage: false };
    } catch {
      // fall through
    }
  }

  const uriList = data.getData("text/uri-list");
  const fromList = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));
  const url = toHttpUrl((fromList ?? data.getData("text/plain")).trim());
  return url ? { url, fromImage: false } : null;
}

/** 从拖放 / 剪贴板文本取出 http(s) 链接。 */
export function readDroppedUrl(data: DataTransfer | { getData: (type: string) => string }): string | null {
  return readDroppedTarget(data)?.url ?? null;
}

/** 拖放纯文本（非 URL）。 */
export function readDroppedText(data: DataTransfer | { getData: (type: string) => string }): string | null {
  const raw = (data.getData("text/plain") || "").trim();
  if (!raw) return null;
  if (readDroppedUrl({ getData: (t) => (t === "text/plain" ? raw : "") })) return null;
  if (/^magnet:\?/i.test(raw)) return null;
  return raw;
}

export type DropKind = "image" | "media" | "stream" | "page" | "magnet" | "torrent";

const IMAGE_EXT =
  /\.(jpe?g|png|gif|webp|bmp|avif|heic|heif|ico|svg|tga|qoi)(\?|$|@)/i;
const MEDIA_EXT =
  /\.(mp4|mkv|webm|mov|avi|m4v|flv|3gp|ogv|wmv|mpe?g|mp3|m4a|aac|flac|wav|opus|ogg|wma|weba|pdf|zip|rar|7z)(\?|$)/i;
const STREAM_EXT = /\.(m3u8|mpd|m4s|ts)(\?|$)/i;

/** 拖放分类：只认后缀 / scheme，不看域名。 */
export function classifyDropUrl(url: string): DropKind {
  if (/^magnet:\?/i.test(url)) return "magnet";
  const path = url.split(/[?#]/)[0] || url;
  if (/\.torrent$/i.test(path)) return "torrent";
  if (STREAM_EXT.test(path)) return "stream";
  if (IMAGE_EXT.test(path)) return "image";
  if (MEDIA_EXT.test(path)) return "media";
  return "page";
}

export function fileNameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    const seg = decodeURIComponent(path.split("/").pop() || "");
    return seg || url.slice(0, 48);
  } catch {
    return url.slice(0, 48);
  }
}

export function bestSelector(result: ProbeResultView): string {
  if (result.kind !== "ytdlp") return "";
  if (isLiveProbe(result.content)) {
    return defaultLiveSelector(result.content.formats || []);
  }
  const formats = [...(result.content.formats || [])].sort((a, b) => {
    const ha = a.height ?? 0;
    const hb = b.height ?? 0;
    if (ha !== hb) return hb - ha;
    return (b.filesize ?? 0) - (a.filesize ?? 0);
  });
  return formats[0]?.selector ?? "";
}

/** 结果标题（各类型字段不同，统一取法）。 */
export function probeTitle(result: ProbeResultView, fallback: string): string {
  switch (result.kind) {
    case "direct":
      return result.content.file_name || fallback;
    case "ytdlp":
      return result.content.title || fallback;
    case "gallery_dl":
      return result.content.title || fallback;
    case "torrent":
      return result.content.name || fallback;
  }
}

export function probeThumb(result: ProbeResultView): string | null {
  return result.kind === "ytdlp" ? (result.content.thumbnail_url ?? null) : null;
}

export function probeFormats(result: ProbeResultView): ProbeFormatView[] {
  return result.kind === "ytdlp" ? (result.content.formats ?? []) : [];
}

/** 解析结果 → 建任务请求；无法直接建任务（如种子需上传文件）时返回 null。 */
export function probeTaskRequest(
  result: ProbeResultView,
  selector: string,
  referer?: string,
): CreateTaskRequest | null {
  switch (result.kind) {
    case "direct": {
      const content = result.content;
      return {
        kind: "direct",
        selection: {
          url: content.canonical_url || content.url,
          referer,
          file_name: content.file_name || undefined,
          file_type: content.media_type !== "unknown" ? content.media_type : undefined,
          extension: content.extension || undefined,
        },
      };
    }
    case "ytdlp": {
      const content = result.content;
      if (isLiveProbe(content)) {
        return liveTaskRequest(content, selector, referer ? { referer } : {}, referer);
      }
      return {
        kind: "ytdlp",
        selection: {
          url: content.canonical_url || content.url,
          format_id: selector || undefined,
          title: content.title || undefined,
          uploader: content.uploader ?? undefined,
          duration_ms: content.duration_ms ?? undefined,
          thumbnail_url: content.thumbnail_url ?? undefined,
          provider: content.provider ?? undefined,
        },
      };
    }
    case "gallery_dl": {
      const content = result.content;
      return {
        kind: "gallery_dl",
        selection: {
          url: content.url,
          title: content.title || undefined,
        },
      };
    }
    case "torrent":
      return null;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 32);
  }
}

export function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}
