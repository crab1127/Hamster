import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import { useTranslation } from "@hdm/i18n/react";
import { Button } from "@hdm/ui/components/button";
import {
  ChevronDown,
  ClipboardPaste,
  Download,
  FileQuestion,
  Link2,
  Loader2,
  Music4,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { requestProbe } from "@/shared/client";
import { fileNameOf, formatDuration, hostOf, kindFromUrl } from "@/shared/media";
import type { MediaKind } from "@/shared/media";
import type {
  CollectCreateRequest,
  ProbeFormat,
  ProbeResponse,
  RecentItem,
} from "@/shared/messages";

/**
 * 链接解析面板（迭代 23 / D-079）。
 *
 * 用途：侧栏除了「看这一页有什么」，还要能处理「我知道那个地址，帮我下」——
 * 用户在别的标签页 / 聊天窗口看到一个视频页或直链，拖进来（或粘贴）就该能下。
 *
 * 全流程都在服务端做：扩展只把地址递过去，`yt-dlp -J` 拿回类型、标题、可选格式，
 * 用户挑一个格式后 `POST /api/collect/tasks` 带 `format_id` 建任务。
 * 这样「解析」和「下载」用的是同一份 yt-dlp，不会出现解析看到 4K、下载却只给 720p。
 *
 * **解析结果累积，不覆盖**（D-081）：用户常常连着解析好几个链接再逐个下载，
 * 每次解析就把上一个结果清掉的话，刚看完的格式列表就没了。这里按地址去重、
 * 最新的排最前，最多留 `MAX_ENTRIES` 条；重复解析同一地址只刷新那一条。
 */

/** 把候选字符串收敛成 http(s) 地址；不是就返回 null。 */
function toHttpUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

interface DroppedTarget {
  url: string;
  /** 拖拽来源本身是不是 `<img>`（地址没扩展名时也能确定是图片）。 */
  fromImage: boolean;
}

/**
 * 读取拖进来的目标，按可靠性依次尝试：
 * 1. `text/html`：从网页里拖图片 / 链接时浏览器会带一份 HTML 片段，
 *    能拿到 `img[src]`（原图或缩略图）或 `a[href]`，比纯文本地址更准；
 * 2. `text/uri-list`：可能是多行、带 `#` 注释，只认第一行有效的 http(s)；
 * 3. `text/plain`：纯文本链接的兜底。
 */
function readDroppedTarget(data: DataTransfer): DroppedTarget | null {
  const html = data.getData("text/html");
  if (html !== "") {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const imgSrc = doc.querySelector("img[src]")?.getAttribute("src")?.trim() ?? "";
      const fromImg = toHttpUrl(imgSrc);
      if (fromImg !== null) {
        return { url: fromImg, fromImage: true };
      }
      const href = doc.querySelector("a[href]")?.getAttribute("href")?.trim() ?? "";
      const fromLink = toHttpUrl(href);
      if (fromLink !== null) {
        return { url: fromLink, fromImage: false };
      }
    } catch {
      // HTML 片段解析失败就继续看后面的类型。
    }
  }

  const uriList = data.getData("text/uri-list");
  const fromList = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));
  const raw = fromList ?? data.getData("text/plain").trim();
  const url = toHttpUrl(raw);
  return url === null ? null : { url, fromImage: false };
}

/** 格式排序：有画面的按高度降序，纯音频沉底，同高度按体积降序。 */
function sortFormats(formats: ProbeFormat[]): ProbeFormat[] {
  return [...formats].sort((a, b) => {
    const ha = a.height ?? 0;
    const hb = b.height ?? 0;
    if (ha !== hb) {
      return hb - ha;
    }
    return (b.filesize ?? 0) - (a.filesize ?? 0);
  });
}

function isAudioOnly(format: ProbeFormat): boolean {
  const codec = format.vcodec ?? "";
  return codec === "" || codec === "none";
}

function headerValue(
  headers: Record<string, string> | null | undefined,
  name: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }
  const want = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === want) {
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    }
  }
  return undefined;
}

function isLiveProbe(result: ProbeResponse): boolean {
  return result.kind === "ytdlp" && Boolean(result.content.is_live && !result.content.is_playlist);
}

/** 直播默认优先最后一条 FLV，再退回最后一条带拉流地址的格式。 */
function defaultLiveSelector(formats: ProbeFormat[]): string {
  const reversed = [...formats].reverse();
  return (
    reversed.find((format) => format.ext === "flv" && format.url)?.selector ??
    reversed.find((format) => format.url)?.selector ??
    formats[0]?.selector ??
    ""
  );
}

function findLiveFormat(formats: ProbeFormat[], selector: string): ProbeFormat | undefined {
  const wanted = selector.split("+")[0] ?? selector;
  return (
    formats.find((format) => format.selector === selector) ??
    formats.find((format) => format.format_id === wanted)
  );
}

/** 默认选最高画质；纯音频排在后面，用户要的话自己点。直播优先 FLV。 */
function bestSelector(result: ProbeResponse): string {
  if (result.kind !== "ytdlp") {
    return "";
  }
  if (isLiveProbe(result)) {
    return defaultLiveSelector(result.content.formats);
  }
  return sortFormats(result.content.formats)[0]?.selector ?? "";
}

function probeTitle(result: ProbeResponse, fallback: string): string {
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

function probeThumb(result: ProbeResponse | null): string | null {
  return result?.kind === "ytdlp" ? (result.content.thumbnail_url ?? null) : null;
}

function probeFormats(result: ProbeResponse): ProbeFormat[] {
  return result.kind === "ytdlp" ? result.content.formats : [];
}

function probeRecentKind(result: ProbeResponse): RecentItem["kind"] {
  if (result.kind === "gallery_dl") {
    return "image";
  }
  if (result.kind === "ytdlp") {
    return result.content.media_type === "audio" ? "audio" : "video";
  }
  if (result.kind === "direct") {
    return result.content.media_type === "image"
      ? "image"
      : result.content.media_type === "audio"
        ? "audio"
        : "video";
  }
  return "page";
}

/** 解析结果 → 建任务请求；无法直接建任务（如种子需上传文件）时返回 null。 */
function probeTaskRequest(
  result: ProbeResponse,
  selector: string,
  referer?: string,
): CollectCreateRequest | null {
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
      if (content.is_live && !content.is_playlist) {
        const format = findLiveFormat(content.formats, selector);
        const streamUrl = format?.url?.trim();
        if (!format || !streamUrl) {
          return null;
        }
        const page = content.canonical_url || content.url;
        return {
          kind: "live",
          selection: {
            url: page,
            stream_url: streamUrl,
            protocol: format.protocol ?? undefined,
            ext: format.ext ?? undefined,
            format_id: format.format_id,
            format_note: format.format_note ?? undefined,
            title: content.title || undefined,
            uploader: content.uploader ?? undefined,
            thumbnail_url: content.thumbnail_url ?? undefined,
            provider: content.provider ?? undefined,
            referer: referer || headerValue(format.http_headers, "Referer") || page,
            user_agent: headerValue(format.http_headers, "User-Agent"),
          },
        };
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

/** 一条解析记录。`url` 即主键：同一地址重复解析只刷新这一条，不堆重复项。 */
interface ProbeEntry {
  url: string;
  /** 解析时的页面地址，下载图片时当 Referer（过防盗链）。 */
  referer: string;
  /** 同一地址连续解析两次时，用来丢掉先回来的那次。 */
  seq: number;
  state: "pending" | "ok" | "error";
  result: ProbeResponse | null;
  error: string | null;
  selector: string;
  at: number;
}

interface ProbeStore {
  entries: ProbeEntry[];
  /** 展开中的地址；默认展开刚解析的那条。 */
  expanded: string[];
}

/** 最多留 12 条：再多的历史用户也不会翻，反而把内存里的格式列表攒大。 */
const MAX_ENTRIES = 12;

/**
 * 面板状态放在模块作用域，而不是组件 state。
 *
 * 侧栏顶部的「嗅探 / 解析」是两个互斥视图，切走时本组件会卸载；状态挂在组件里
 * 就意味着「切去嗅探看一眼，再切回来解析结果全没了」——正好是用户抱怨的那种丢失。
 * 一个模块级 store + `useSyncExternalStore` 就够了，不必把状态提升到 App。
 */
let store: ProbeStore = { entries: [], expanded: [] };
const listeners = new Set<() => void>();

function subscribeProbe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getProbeStore(): ProbeStore {
  return store;
}

function updateProbeStore(next: (prev: ProbeStore) => ProbeStore): void {
  store = next(store);
  for (const listener of listeners) {
    listener();
  }
}

interface ProbePanelProps {
  /** 当前标签页地址：作为「解析本页」的入口，也是解析时的 Referer 兜底。 */
  pageUrl: string;
  pageTitle: string;
  /** 按解析结果组装好的建任务请求（`{kind, selection}`）。 */
  onCollect: (request: CollectCreateRequest, label: string, recentKind: RecentItem["kind"]) => void;
  /** 采集任务创建中（禁用下载按钮）。 */
  busy: boolean;
}

export function ProbePanel({ pageUrl, pageTitle, onCollect, busy }: ProbePanelProps) {
  const { t } = useTranslation("panel");
  const { t: tc } = useTranslation();
  const { entries, expanded } = useSyncExternalStore(subscribeProbe, getProbeStore, getProbeStore);
  const [input, setInput] = useState("");
  /** 操作级提示（拖进来的不是链接、剪贴板为空）；单条解析的失败记在条目上。 */
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const seqRef = useRef(0);
  const dragDepth = useRef(0);

  /** 输入框里这个地址是不是正在解析（只禁这一个按钮，别的地址照样能解析）。 */
  const inputBusy = entries.some((entry) => entry.url === input.trim() && entry.state === "pending");
  const pageBusy = pageUrl !== "" && entries.some((entry) => entry.url === pageUrl && entry.state === "pending");

  const parse = useCallback(
    async (raw: string) => {
      const url = raw.trim();
      if (url === "") {
        return;
      }
      seqRef.current += 1;
      const seq = seqRef.current;
      setNotice(null);

      // 先落一条 pending：同一地址重复解析时**替换**旧条目并置顶，不新增。
      const entry: ProbeEntry = {
        url,
        referer: pageUrl,
        seq,
        state: "pending",
        result: null,
        error: null,
        selector: "",
        at: Date.now(),
      };
      updateProbeStore((prev) => {
        const kept = [entry, ...prev.entries.filter((item) => item.url !== url)].slice(0, MAX_ENTRIES);
        const alive = new Set(kept.map((item) => item.url));
        const expandedNext = prev.expanded.filter((item) => alive.has(item));
        return {
          entries: kept,
          expanded: expandedNext.includes(url) ? expandedNext : [...expandedNext, url],
        };
      });

      const reply = await requestProbe({
        url,
        // 拖进来的链接多半是从当前页复制的，Referer 用当前页能过不少防盗链。
        referer: pageUrl || undefined,
      });

      updateProbeStore((prev) => ({
        ...prev,
        entries: prev.entries.map((item) => {
          // 同一地址又发起了一次解析：这次的结果已经过期，丢掉。
          if (item.url !== url || item.seq !== seq) {
            return item;
          }
          if (!reply.ok) {
            const error =
              reply.code === "OFFLINE"
                ? t("probe.offline")
                : t("probe.errorWithCode", { message: reply.message, code: reply.code });
            return { ...item, state: "error", error };
          }
          return {
            ...item,
            state: "ok",
            result: reply.data,
            selector: bestSelector(reply.data),
          };
        }),
      }));
    },
    [pageUrl, t],
  );

  const onDrop = useCallback(
    (event: ReactDragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const dropped = readDroppedTarget(event.dataTransfer);
      if (dropped === null) {
        setNotice(t("probe.notLink"));
        return;
      }
      const mediaKind: MediaKind | null = dropped.fromImage
        ? "image"
        : kindFromUrl(dropped.url);
      // 图片不走 yt-dlp 解析：拖进来直接建 direct 任务，和侧栏勾选的行为一致。
      if (mediaKind === "image") {
        onCollect(
          {
            kind: "direct",
            selection: {
              url: dropped.url,
              referer: pageUrl || undefined,
              file_name: fileNameOf(dropped.url),
              file_type: "image",
            },
          },
          fileNameOf(dropped.url),
          "image",
        );
        setNotice(t("probe.imageTaskAdded"));
        return;
      }
      setInput(dropped.url);
      void parse(dropped.url);
    },
    [onCollect, pageUrl, parse, t],
  );

  /** 从剪贴板读一次（侧栏里 `navigator.clipboard.readText` 需要用户手势，这里就是手势）。 */
  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text === "") {
        setNotice(t("probe.clipboardEmpty"));
        return;
      }
      setInput(text);
      await parse(text);
    } catch {
      // 没授权 / 非安全上下文：不报错，让用户手动粘贴。
      setNotice(t("probe.clipboardUnavailable"));
    }
  }, [parse, t]);

  const toggleEntry = useCallback((url: string) => {
    updateProbeStore((prev) => ({
      ...prev,
      expanded: prev.expanded.includes(url)
        ? prev.expanded.filter((item) => item !== url)
        : [...prev.expanded, url],
    }));
  }, []);

  const chooseFormat = useCallback((url: string, selector: string) => {
    updateProbeStore((prev) => ({
      ...prev,
      entries: prev.entries.map((item) => (item.url === url ? { ...item, selector } : item)),
    }));
  }, []);

  const clearAll = useCallback(() => {
    updateProbeStore(() => ({ entries: [], expanded: [] }));
  }, []);

  const download = (entry: ProbeEntry) => {
    if (entry.result === null) {
      return;
    }
    const result = entry.result;
    const request = probeTaskRequest(result, entry.selector, entry.referer || pageUrl || undefined);
    if (request === null) {
      if (result.kind === "ytdlp" && result.content.is_live && !result.content.is_playlist) {
        setNotice(t("probe.liveMissingStream"));
      }
      return;
    }
    onCollect(
      request,
      probeTitle(result, hostOf(entry.url) || entry.url),
      probeRecentKind(result),
    );
  };

  // 面板挂载期间一直监听拖拽：用户不会先瞄准某个小区域再拖，整块面板都该是落点。
  useEffect(() => {
    const onDragEnter = (event: DragEvent) => {
      if (
        !event.dataTransfer?.types.includes("text/uri-list") &&
        !event.dataTransfer?.types.includes("text/plain") &&
        !event.dataTransfer?.types.includes("text/html")
      ) {
        return;
      }
      dragDepth.current += 1;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent) => {
      // 不 preventDefault 的话浏览器会拒绝 drop（默认是「禁止放置」）。
      event.preventDefault();
    };
    const onDragLeave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) {
        setDragging(false);
      }
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
    };
  }, []);

  return (
    <div
      className="relative flex h-full flex-col"
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-primary/10 backdrop-blur-[1px]">
          <div className="rounded-lg border-2 border-dashed border-primary px-4 py-6 text-center">
            <Link2 className="mx-auto size-5 text-primary" />
            <p className="mt-1 text-xs font-medium text-primary">{t("probe.dropHint")}</p>
          </div>
        </div>
      )}

      <div className="space-y-1.5 border-b px-3 py-2">
        <div className="flex items-center gap-1">
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void parse(input);
              }
            }}
            placeholder={t("probe.inputPlaceholder")}
            aria-label={t("probe.inputAria")}
            spellCheck={false}
            className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-[11px] outline-none focus:border-primary"
          />
          <Button
            size="xs"
            onClick={() => void parse(input)}
            disabled={inputBusy || input.trim() === ""}
            aria-label={t("probe.parseAria")}
          >
            {inputBusy ? <Loader2 className="animate-spin" /> : null}
            {t("probe.parse")}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {/*
            当前页不能靠拖拽：拖拽只能拖「页面里的东西」，拖不进页面自身。
            所以这里必须有一个明确的按钮（用 secondary 让它比旁边的 ghost 显眼）。
          */}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              setInput(pageUrl);
              void parse(pageUrl);
            }}
            disabled={pageUrl === "" || pageBusy}
            title={
              pageUrl === ""
                ? t("probe.noPageUrl")
                : t("probe.parsePageTitle", { title: pageTitle || pageUrl })
            }
            aria-label={t("probe.parsePageAria")}
          >
            {pageBusy ? <Loader2 className="animate-spin" /> : <Link2 />}
            {t("probe.parsePage")}
          </Button>
          <Button variant="ghost" size="xs" onClick={() => void pasteFromClipboard()}>
            <ClipboardPaste />
            {t("probe.pasteClipboard")}
          </Button>
          {entries.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto"
              onClick={clearAll}
              title={t("probe.clearTitle")}
            >
              <Trash2 />
              {t("probe.clear")}
            </Button>
          )}
          {entries.length === 0 && (
            <span className="ml-auto text-[10px] text-muted-foreground">
              {t("probe.serverYtdlp")}
            </span>
          )}
        </div>

        {pageUrl === "" && (
          <p className="text-[10px] leading-snug text-muted-foreground">
            {t("probe.noPageUrlHint")}
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {notice !== null && (
          <div className="m-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-destructive" />
            <p className="min-w-0 flex-1 text-[11px] leading-snug text-destructive">{notice}</p>
          </div>
        )}

        {entries.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <Link2 className="size-6 text-muted-foreground" />
            <p className="text-xs font-medium">{t("probe.emptyTitle")}</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("probe.emptyDesc")}
            </p>
          </div>
        )}

        {entries.length > 0 && (
          <ul className="space-y-1.5 p-2">
            {entries.map((entry) => {
              const open = expanded.includes(entry.url);
              const result = entry.result;
              const formats = result === null ? [] : sortFormats(probeFormats(result));
              const ytdlp = result?.kind === "ytdlp" ? result.content : null;
              const thumb = probeThumb(result);
              const noFormats = result !== null && result.kind === "ytdlp" && formats.length === 0;
              const title = result
                ? probeTitle(result, hostOf(entry.url) || entry.url)
                : hostOf(entry.url) || entry.url;
              const failed = entry.state === "error";

              return (
                <li
                  key={entry.url}
                  data-probe-entry={entry.url}
                  data-probe-state={entry.state}
                  className="overflow-hidden rounded-md border"
                >
                  <button
                    type="button"
                    onClick={() => toggleEntry(entry.url)}
                    aria-expanded={open}
                    className="flex w-full items-start gap-2 p-1.5 text-left transition-colors hover:bg-muted/40"
                  >
                    {thumb !== null ? (
                      <img
                        src={thumb}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="h-10 w-16 shrink-0 rounded border object-cover"
                      />
                    ) : (
                      <span className="grid h-10 w-16 shrink-0 place-items-center rounded border bg-muted/50 text-muted-foreground">
                        {entry.state === "pending" ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <FileQuestion className="size-3.5" />
                        )}
                      </span>
                    )}

                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-1 text-[11px] font-medium leading-tight" title={title}>
                        {title}
                      </p>
                      <p
                        className={`mt-0.5 line-clamp-1 text-[10px] leading-snug ${
                          failed ? "text-destructive" : "text-muted-foreground"
                        }`}
                        title={failed ? (entry.error ?? "") : entry.url}
                      >
                        {entry.state === "pending"
                          ? t("probe.pending")
                          : failed || result === null
                            ? (entry.error ?? t("probe.parseFailed"))
                            : [
                                ytdlp?.provider ?? hostOf(entry.url),
                                ytdlp?.uploader,
                                ytdlp?.duration_ms != null
                                  ? formatDuration(ytdlp.duration_ms / 1000)
                                  : null,
                                result.kind === "gallery_dl"
                                  ? t("probe.galleryCount", { count: result.content.entry_count })
                                  : result.kind === "torrent"
                                    ? t("probe.torrentCount", { count: result.content.files.length })
                                    : formats.length > 0
                                      ? t("probe.formatsCount", { count: formats.length })
                                      : t("probe.directLink"),
                              ]
                                .filter((part): part is string => Boolean(part))
                                .join(" · ")}
                      </p>
                    </div>

                    <ChevronDown
                      className={`mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform ${
                        open ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {open && result !== null && (
                    <div className="space-y-2 border-t p-2">
                      <p className="truncate text-[10px] text-muted-foreground" title={entry.url}>
                        {result.kind === "ytdlp"
                          ? result.content.cached
                            ? t("probe.cached")
                            : t("probe.parseTime", {
                                seconds: ((result.content.elapsed_ms ?? 0) / 1000).toFixed(1),
                              })
                          : result.kind === "gallery_dl"
                            ? t("probe.galleryCount", { count: result.content.entry_count })
                            : result.kind === "torrent"
                              ? t("probe.torrentCount", { count: result.content.files.length })
                              : t("probe.directLink")}
                        {ytdlp?.is_playlist
                          ? t("probe.playlistSuffix", { count: ytdlp.entry_count ?? 0 })
                          : ""}
                        {` · ${hostOf(entry.url)}`}
                      </p>

                      {ytdlp?.is_playlist && (
                        <p className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] leading-snug text-amber-700">
                          {t("probe.playlistNotice")}
                        </p>
                      )}

                      {formats.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-[10px] font-medium text-muted-foreground">
                            {t("probe.formatsTitle", { count: formats.length })}
                          </p>
                          <ul className="max-h-56 space-y-0.5 overflow-y-auto pr-0.5">
                            {formats.map((format) => {
                              const active = entry.selector === format.selector;
                              return (
                                <li key={`${entry.url}-${format.format_id}-${format.selector}`}>
                                  <label
                                    className={`flex cursor-pointer items-center gap-1.5 rounded border px-1.5 py-1 text-[11px] ${
                                      active
                                        ? "border-primary bg-primary/5"
                                        : "border-transparent hover:bg-muted"
                                    }`}
                                  >
                                    <input
                                      type="radio"
                                      name={`probe-format-${entry.url}`}
                                      checked={active}
                                      onChange={() => chooseFormat(entry.url, format.selector)}
                                      className="size-3 accent-primary"
                                    />
                                    {isAudioOnly(format) && (
                                      <Music4 className="size-3 shrink-0 opacity-60" />
                                    )}
                                    <span className="min-w-0 flex-1 truncate">{format.label}</span>
                                    {format.protocol != null && format.protocol.includes("m3u8") && (
                                      <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] text-muted-foreground">
                                        HLS
                                      </span>
                                    )}
                                  </label>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}

                      {noFormats && (
                        <p className="rounded border bg-muted/40 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                          {t("probe.noFormats")}
                        </p>
                      )}

                      <div className="flex items-center gap-1.5">
                        <Button
                          className="flex-1"
                          size="sm"
                          onClick={() => download(entry)}
                          disabled={busy}
                          aria-label={t("probe.downloadAria")}
                        >
                          <Download />
                          {result.kind === "direct"
                            ? t("probe.downloadDirect")
                            : result.kind === "gallery_dl"
                              ? t("probe.downloadGallery")
                              : result.kind === "ytdlp" &&
                                  result.content.is_live &&
                                  !result.content.is_playlist
                                ? t("probe.recordLive")
                                : entry.selector !== ""
                                  ? t("probe.downloadSelected")
                                  : t("probe.downloadDefault")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void parse(entry.url)}
                          title={t("probe.reparseTitle")}
                          aria-label={t("probe.reparseAria")}
                        >
                          <RefreshCw />
                        </Button>
                      </div>
                    </div>
                  )}

                  {open && failed && (
                    <div className="flex items-center gap-1.5 border-t p-2">
                      <p className="min-w-0 flex-1 text-[10px] leading-snug text-destructive">
                        {entry.error}
                      </p>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void parse(entry.url)}
                        aria-label={t("probe.retryAria")}
                      >
                        <RefreshCw />
                        {tc("action.retry")}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
