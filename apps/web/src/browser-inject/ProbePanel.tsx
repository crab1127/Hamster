import { translate } from "@/i18n";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
} from "react";
import {
  bestSelector,
  classifyDropUrl,
  fileNameFromUrl,
  formatDuration,
  formatSize,
  hostOf,
  probeFormats,
  probeThumb,
  probeTitle,
  readDroppedTarget,
} from "./bridge";
import type { IngestState, ProbeEntry, ProbeFormatView, ProbeResultView } from "./types";

const MAX_ENTRIES = 12;

interface ProbeStore {
  entries: ProbeEntry[];
  expanded: string[];
}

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
  for (const listener of listeners) listener();
}

/** 供 App 在收到主窗 probe 结果时回填（与模块 store 同步）。 */
export function applyProbeResult(
  url: string,
  payload: {
    ok: boolean;
    message?: string;
    result?: ProbeResultView | null;
  },
): void {
  updateProbeStore((prev) => ({
    ...prev,
    entries: prev.entries.map((item) => {
      if (item.url !== url) return item;
      if (!payload.ok || !payload.result) {
        return {
          ...item,
          state: "error",
          error: payload.message || translate("解析失败"),
          result: null,
        };
      }
      return {
        ...item,
        state: "ok",
        result: payload.result,
        error: null,
        selector: bestSelector(payload.result),
      };
    }),
  }));
}

export function beginProbeRequest(url: string, referer: string): number {
  const seq = Date.now();
  const entry: ProbeEntry = {
    url,
    referer,
    seq,
    state: "pending",
    result: null,
    error: null,
    selector: "",
    at: Date.now(),
  };
  updateProbeStore((prev) => {
    const kept = [entry, ...prev.entries.filter((e) => e.url !== url)].slice(
      0,
      MAX_ENTRIES,
    );
    const alive = new Set(kept.map((e) => e.url));
    const expanded = prev.expanded.filter((u) => alive.has(u));
    return {
      entries: kept,
      expanded: expanded.includes(url) ? expanded : [...expanded, url],
    };
  });
  return seq;
}

function sortFormats(formats: ProbeFormatView[]): ProbeFormatView[] {
  return [...formats].sort((a, b) => {
    const ha = a.height ?? 0;
    const hb = b.height ?? 0;
    if (ha !== hb) return hb - ha;
    return (b.filesize ?? 0) - (a.filesize ?? 0);
  });
}

interface ProbePanelProps {
  pageUrl: string;
  pageTitle: string;
  status: Record<string, IngestState>;
  busy: boolean;
  onRequestProbe: (url: string) => void;
  onIngest: (entry: ProbeEntry, result: ProbeResultView) => void;
  /** 拖进来的图片直接建 direct 任务（不走 yt-dlp 解析）。 */
  onIngestDirect?: (url: string, label: string) => void;
}

export function ProbePanel({
  pageUrl,
  pageTitle,
  status,
  busy,
  onRequestProbe,
  onIngest,
  onIngestDirect,
}: ProbePanelProps) {
  const { entries, expanded } = useSyncExternalStore(
    subscribeProbe,
    getProbeStore,
    getProbeStore,
  );
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const inputBusy =
    input.trim() !== "" &&
    entries.some((e) => e.url === input.trim() && e.state === "pending");
  const pageBusy =
    pageUrl !== "" &&
    entries.some((e) => e.url === pageUrl && e.state === "pending");

  const parse = useCallback(
    (raw: string) => {
      const url = raw.trim();
      if (!url) return;
      let normalized = url;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          setNotice(translate("只支持 http(s) 链接"));
          return;
        }
        normalized = parsed.href;
      } catch {
        setNotice(translate("不是合法链接"));
        return;
      }
      setNotice(null);
      setInput(normalized);
      onRequestProbe(normalized);
    },
    [onRequestProbe],
  );

  const onDrop = useCallback(
    (event: ReactDragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const dropped = readDroppedTarget(event.dataTransfer);
      if (!dropped) {
        setNotice(translate("拖进来的不是 http(s) 链接"));
        return;
      }
      const kind = dropped.fromImage ? "image" : classifyDropUrl(dropped.url);
      if (kind === "image" && onIngestDirect) {
        onIngestDirect(dropped.url, fileNameFromUrl(dropped.url));
        setNotice(translate("已识别为图片，已添加下载任务"));
        return;
      }
      parse(dropped.url);
    },
    [onIngestDirect, parse],
  );

  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setNotice(translate("剪贴板是空的"));
        return;
      }
      parse(text);
    } catch {
      setNotice(translate("读不到剪贴板，直接在输入框里粘贴（Ctrl+V）即可"));
    }
  }, [parse]);

  const toggleEntry = useCallback((url: string) => {
    updateProbeStore((prev) => ({
      ...prev,
      expanded: prev.expanded.includes(url)
        ? prev.expanded.filter((u) => u !== url)
        : [...prev.expanded, url],
    }));
  }, []);

  const chooseFormat = useCallback((url: string, selector: string) => {
    updateProbeStore((prev) => ({
      ...prev,
      entries: prev.entries.map((e) =>
        e.url === url ? { ...e, selector } : e,
      ),
    }));
  }, []);

  const clearAll = useCallback(() => {
    updateProbeStore(() => ({ entries: [], expanded: [] }));
  }, []);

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
      event.preventDefault();
    };
    const onDragLeave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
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
      className="probe"
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="probe-drop-mask">
          <div className="box">{translate("松开即解析这个链接")}</div>
        </div>
      )}

      <div className="probe-input">
        <div className="probe-input-row">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") parse(input);
            }}
            placeholder={translate("粘贴视频页 / 图片直链，或把链接拖进来")}
            aria-label={translate("要解析的链接")}
            spellCheck={false}
          />
          <button
            type="button"
            className="btn"
            disabled={inputBusy || input.trim() === ""}
            onClick={() => parse(input)}
          >
            {inputBusy ? "…" : translate("解析")}
          </button>
        </div>
        <div className="probe-actions-row">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={pageUrl === "" || pageBusy}
            title={pageTitle || pageUrl}
            onClick={() => parse(pageUrl)}
          >
            {pageBusy ? translate("解析中…") : translate("解析本页")}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void pasteFromClipboard()}
          >
            {" "}{translate("从剪贴板")}{" "}</button>
          {entries.length > 0 ? (
            <button
              type="button"
              className="btn btn-ghost"
              style={{ marginLeft: "auto" }}
              onClick={clearAll}
              title={translate("清空解析记录")}
            >
              {" "}{translate("清空")}{" "}</button>
          ) : (
            <span className="probe-hint" style={{ marginLeft: "auto" }}>
              {" "}{translate("服务端 yt-dlp")}{" "}</span>
          )}
        </div>
      </div>

      <div className="body">
        {notice && <div className="probe-notice">{notice}</div>}

        {entries.length === 0 && (
          <div className="empty">
            <div className="title">{translate("把链接拖进来，或点「解析本页」")}</div>
            <p className="desc">
              {" "}{translate("B 站 / YouTube 等页面交给服务端 yt-dlp，图集交给 gallery-dl，图片与直链走 HTTP 下载。 解析结果会列出可选格式；切到「嗅探」再回来也不会丢。")}{" "}</p>
          </div>
        )}

        {entries.length > 0 && (
          <ul className="probe-list">
            {entries.map((entry) => {
              const open = expanded.includes(entry.url);
              const result = entry.result;
              const formats = result ? sortFormats(probeFormats(result)) : [];
              const st = status[entry.url]?.phase ?? "idle";
              const stMsg = status[entry.url]?.message;
              const title = result
                ? probeTitle(result, hostOf(entry.url))
                : entry.state === "pending"
                  ? translate("解析中…")
                  : hostOf(entry.url);
              const failed = entry.state === "error";
              const thumb = result ? probeThumb(result) : null;
              const ytdlp = result?.kind === "ytdlp" ? result.content : null;
              const noFormats = result != null && result.kind === "ytdlp" && formats.length === 0;

              return (
                <li key={entry.url} className="probe-entry">
                  <button
                    type="button"
                    className="probe-entry-head"
                    onClick={() => toggleEntry(entry.url)}
                    aria-expanded={open}
                  >
                    {thumb ? (
                      <img
                        className="probe-thumb"
                        src={thumb}
                        alt=""
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span className="probe-thumb ph">
                        {entry.state === "pending" ? "…" : "link"}
                      </span>
                    )}
                    <div className="probe-entry-meta">
                      <div className="name" title={title}>
                        {title}
                      </div>
                      <div
                        className={`sub${failed ? " err" : ""}`}
                        title={failed ? entry.error || "" : entry.url}
                      >
                        {entry.state === "pending"
                          ? translate("解析中…（视频页通常几秒）")
                          : failed || !result
                            ? entry.error || translate("解析失败")
                            : [
                                ytdlp?.provider ?? hostOf(entry.url),
                                ytdlp?.uploader,
                                ytdlp?.duration_ms
                                  ? formatDuration(ytdlp.duration_ms)
                                  : null,
                                result.kind === "gallery_dl"
                                  ? translate("图集 · {{p0}} 项", {
                                      p0: result.content.entry_count,
                                    })
                                  : result.kind === "torrent"
                                    ? translate("种子 · {{p0}} 个文件", {
                                        p0: result.content.files.length,
                                      })
                                    : formats.length > 0
                                      ? translate("{{p0}} 个格式", { p0: formats.length })
                                      : translate("直链"),
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                      </div>
                    </div>
                    <span className={`probe-chevron${open ? " open" : ""}`}>
                      ▾
                    </span>
                  </button>

                  {open && result && (
                    <div className="probe-body">
                      <div className="meta-line" title={entry.url}>
                        {result.kind === "ytdlp"
                          ? result.content.cached
                            ? translate("命中缓存")
                            : result.content.elapsed_ms != null
                              ? translate("解析耗时 {{p0}}s", {
                                  p0: (result.content.elapsed_ms / 1000).toFixed(1),
                                })
                              : hostOf(entry.url)
                          : result.kind === "gallery_dl"
                            ? translate("图集共 {{p0}} 项", { p0: result.content.entry_count })
                            : result.kind === "torrent"
                              ? translate("种子 · {{p0}} 个文件", {
                                  p0: result.content.files.length,
                                })
                              : translate("直链")}
                        {ytdlp?.is_playlist
                          ? translate(" · 播放列表（{{p0}} 个）", { p0: ytdlp.entry_count ?? "?" })
                          : ""}
                        {` · ${hostOf(entry.url)}`}
                      </div>

                      {ytdlp?.is_playlist && (
                        <p className="probe-hint">
                          {" "}{translate("播放列表本轮只下第一个条目；整批请到素材库采集页粘贴合集地址。")}{" "}</p>
                      )}

                      {formats.length > 0 && (
                        <div className="format-list">
                          {formats.map((fmt) => {
                            const active = entry.selector === fmt.selector;
                            return (
                              <label
                                key={fmt.selector}
                                className={active ? "active" : undefined}
                              >
                                <input
                                  type="radio"
                                  name={`fmt-${entry.url}`}
                                  checked={active}
                                  onChange={() =>
                                    chooseFormat(entry.url, fmt.selector)
                                  }
                                />
                                <span style={{ flex: 1, minWidth: 0 }}>
                                  {fmt.label || fmt.selector}
                                  {fmt.filesize
                                    ? ` · ${formatSize(fmt.filesize)}`
                                    : ""}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}

                      {noFormats && (
                        <p className="probe-hint">
                          {" "}{translate("没有列出可选格式（多为直链），下载将走默认选择器。")}{" "}</p>
                      )}

                      {st === "error" && stMsg ? (
                        <p className="probe-hint" style={{ color: "#f87171" }}>
                          {stMsg}
                        </p>
                      ) : null}

                      <div className="probe-dl">
                        <button
                          type="button"
                          className={`btn${st === "done" ? "" : ""}${st === "error" ? " btn-outline" : ""}`}
                          style={
                            st === "done"
                              ? { background: "#059669" }
                              : st === "error"
                                ? { borderColor: "#dc2626", color: "#fca5a5" }
                                : undefined
                          }
                          disabled={busy || st === "running" || st === "done"}
                          onClick={() => onIngest(entry, result)}
                          title={stMsg}
                        >
                          {st === "running"
                            ? translate("处理中…")
                            : st === "done"
                              ? translate("已提交")
                              : st === "error"
                                ? translate("重试下载")
                                : result.kind === "direct"
                                  ? translate("下载这个直链")
                                  : result.kind === "gallery_dl"
                                    ? translate("下载整组图集")
                                    : result.kind === "ytdlp" &&
                                        result.content.is_live &&
                                        !result.content.is_playlist
                                      ? translate("开始录制")
                                      : entry.selector
                                        ? translate("下载选中格式")
                                        : translate("下载（默认画质）")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline"
                          title={translate("重新解析")}
                          onClick={() => onRequestProbe(entry.url)}
                        >
                          ↻
                        </button>
                      </div>
                    </div>
                  )}

                  {open && failed && (
                    <div className="probe-body">
                      <p className="probe-hint" style={{ color: "#f87171" }}>
                        {entry.error}
                      </p>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => onRequestProbe(entry.url)}
                      >
                        {" "}{translate("重试")}{" "}</button>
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

/** 当前解析条数（FAB 角标）。 */
export function useProbeCount(): number {
  const { entries } = useSyncExternalStore(
    subscribeProbe,
    getProbeStore,
    getProbeStore,
  );
  return entries.length;
}

export function usePendingProbeCount(): number {
  const { entries } = useSyncExternalStore(
    subscribeProbe,
    getProbeStore,
    getProbeStore,
  );
  return entries.filter((e) => e.state === "pending").length;
}
