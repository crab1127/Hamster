import type { ProbeResultView } from "./types";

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

/** 从拖放 / 剪贴板文本取出 http(s) 链接。 */
export function readDroppedUrl(data: DataTransfer | { getData: (type: string) => string }): string | null {
  const uriList = data.getData("text/uri-list");
  const fromList = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));
  const raw = (fromList ?? data.getData("text/plain")).trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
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
  const formats = [...(result.formats || [])].sort((a, b) => {
    const ha = a.height ?? 0;
    const hb = b.height ?? 0;
    if (ha !== hb) return hb - ha;
    return (b.filesize ?? 0) - (a.filesize ?? 0);
  });
  return formats[0]?.selector ?? "";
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
