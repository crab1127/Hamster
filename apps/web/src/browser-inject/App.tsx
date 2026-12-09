import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import {
  bestSelector,
  emit,
  formatDuration,
  formatSize,
  hash,
  hostOf,
  readDroppedUrl,
} from "./bridge";
import { extractClip } from "./clip";
import { startSniffer } from "./sniff";
import type {
  IngestStatus,
  ProbeEntry,
  ProbeResultView,
  SniffKind,
  SniffedItem,
} from "./types";

const MAX_PROBE = 12;

type Mode = "sniff" | "probe";

interface AppProps {
  label: string;
}

interface ToastState {
  ok: boolean;
  message: string;
}

export function App({ label }: AppProps) {
  const [mode, setMode] = useState<Mode>("sniff");
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SniffedItem[]>([]);
  const [status, setStatus] = useState<Record<string, IngestStatus>>({});
  const [probes, setProbes] = useState<ProbeEntry[]>([]);
  const [filter, setFilter] = useState<SniffKind | "all">("all");
  const [fabDragOver, setFabDragOver] = useState(false);
  const [panelDragOver, setPanelDragOver] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [selBubble, setSelBubble] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const stopSniffRef = useRef<(() => void) | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const requestProbe = useCallback(
    (url: string) => {
      setProbes((prev) => {
        const next = prev.filter((p) => p.url !== url);
        next.unshift({
          url,
          state: "pending",
          result: null,
          error: null,
          selector: "",
        });
        if (next.length > MAX_PROBE) next.length = MAX_PROBE;
        return next;
      });
      setMode("probe");
      setOpen(true);
      emit("sniff-probe-request", {
        label,
        url,
        pageUrl: location.href,
      });
    },
    [label],
  );

  const restartSniff = useCallback(() => {
    stopSniffRef.current?.();
    setItems([]);
    setStatus({});
    stopSniffRef.current = startSniffer((item) => {
      setItems((prev) => {
        if (prev.some((x) => x.url === item.url)) return prev;
        emit("resource-sniffed", {
          label,
          url: item.url,
          type: item.kind,
          name: item.name,
          size: item.size,
          source: item.pageUrl,
        });
        return [...prev, item];
      });
    });
  }, [label]);

  useEffect(() => {
    restartSniff();
    return () => {
      stopSniffRef.current?.();
      stopSniffRef.current = null;
    };
  }, [restartSniff]);

  const showToast = useCallback((ok: boolean, message: string) => {
    setToast({ ok, message });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    window.__HDM_SNIFF_INGEST_RESULT__ = (payload) => {
      if (!payload?.url) return;
      setStatus((prev) => ({
        ...prev,
        [payload.url]: payload.ok ? "done" : "error",
      }));
    };
    window.__HDM_SNIFF_PROBE_RESULT__ = (payload) => {
      if (!payload?.url) return;
      setProbes((prev) => {
        const idx = prev.findIndex((p) => p.url === payload.url);
        if (idx < 0) return prev;
        const next = [...prev];
        if (payload.ok && payload.result) {
          const result = payload.result;
          next[idx] = {
            url: payload.url,
            state: "ok",
            result,
            error: null,
            selector: bestSelector(result),
          };
        } else {
          next[idx] = {
            ...next[idx]!,
            state: "error",
            result: null,
            error: payload.message || "解析失败",
          };
        }
        return next;
      });
    };
    window.__HDM_TOOL_RESULT__ = (payload) => {
      setToolBusy(false);
      showToast(Boolean(payload?.ok), payload?.message || (payload?.ok ? "完成" : "失败"));
    };
    return () => {
      delete window.__HDM_SNIFF_INGEST_RESULT__;
      delete window.__HDM_SNIFF_PROBE_RESULT__;
      delete window.__HDM_TOOL_RESULT__;
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [showToast]);

  const runPageCapture = () => {
    setOpen(false);
    setToolBusy(true);
    emit("capture-page-request", {
      label,
      pageUrl: location.href,
      title: document.title,
    });
  };

  const runRegionCapture = () => {
    setOpen(false);
    setToolBusy(true);
    emit("capture-region-request", {
      label,
      pageUrl: location.href,
      title: document.title,
    });
  };

  const runClip = () => {
    const extracted = extractClip();
    if (!extracted.ok) {
      showToast(false, extracted.error);
      return;
    }
    setOpen(false);
    setToolBusy(true);
    emit("clip-request", {
      label,
      pageUrl: location.href,
      title: extracted.title || document.title,
      markdown: extracted.markdown,
      images: extracted.images,
    });
  };

  const saveSelectionText = useCallback(
    (text: string) => {
      const content = text.trim();
      if (!content) {
        showToast(false, "请先选中一段文字");
        return;
      }
      setSelBubble(null);
      setToolBusy(true);
      emit("text-request", {
        label,
        pageUrl: location.href,
        title: document.title,
        content,
      });
    },
    [label, showToast],
  );

  const runSaveSelection = () => {
    const text = window.getSelection()?.toString() ?? "";
    saveSelectionText(text);
  };

  useEffect(() => {
    const onMouseUp = () => {
      // 等浏览器把选区画完再量
      window.setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? "";
        if (!text || text.length < 2 || !sel || sel.rangeCount === 0) {
          setSelBubble(null);
          return;
        }
        // 点在浮层里松开时不抢选区气泡
        const anchor = sel.anchorNode;
        if (anchor) {
          const el =
            anchor.nodeType === Node.ELEMENT_NODE
              ? (anchor as Element)
              : anchor.parentElement;
          if (el?.closest?.("[data-hdm-sniff-overlay]")) {
            return;
          }
        }
        try {
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect.width < 2 && rect.height < 2) {
            setSelBubble(null);
            return;
          }
          setSelBubble({
            text,
            x: rect.left + rect.width / 2,
            y: Math.max(8, rect.top),
          });
        } catch {
          setSelBubble(null);
        }
      }, 10);
    };
    const onScrollOrKey = () => setSelBubble(null);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("scroll", onScrollOrKey, true);
    document.addEventListener("keydown", onScrollOrKey, true);
    return () => {
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("scroll", onScrollOrKey, true);
      document.removeEventListener("keydown", onScrollOrKey, true);
    };
  }, []);

  const makeDropHandlers = useCallback(
    (setOver: (v: boolean) => void) => {
      const depth = { n: 0 };
      return {
        onDragEnter: (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          depth.n += 1;
          setOver(true);
        },
        onDragOver: (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          depth.n = Math.max(0, depth.n - 1);
          if (depth.n === 0) setOver(false);
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          depth.n = 0;
          setOver(false);
          const url = e.dataTransfer ? readDroppedUrl(e.dataTransfer) : null;
          if (!url) return;
          setOpen(true);
          setMode("probe");
          requestProbe(url);
        },
      };
    },
    [requestProbe],
  );

  const fabDrop = useMemo(
    () => makeDropHandlers(setFabDragOver),
    [makeDropHandlers],
  );
  const panelDrop = useMemo(
    () => makeDropHandlers(setPanelDragOver),
    [makeDropHandlers],
  );

  const visibleSniff = useMemo(() => {
    if (filter === "all") return items;
    return items.filter((i) => i.kind === filter);
  }, [filter, items]);

  const badgeCount = mode === "probe" ? probes.length : items.length;
  const pendingProbe = probes.filter((p) => p.state === "pending").length;

  const pasteProbe = () => {
    void navigator.clipboard
      .readText()
      .then((text) => {
        const url = readDroppedUrl({
          getData: (type: string) => (type === "text/plain" ? text : ""),
        });
        if (url) requestProbe(url);
      })
      .catch(() => {});
  };

  const ingestSniff = (item: SniffedItem) => {
    setStatus((prev) => ({ ...prev, [item.url]: "running" }));
    emit("sniff-ingest-request", {
      label,
      url: item.url,
      type: item.kind,
      name: item.name,
      pageUrl: item.pageUrl || location.href,
    });
  };

  const ingestProbe = (entry: ProbeEntry, result: ProbeResultView) => {
    setStatus((prev) => ({ ...prev, [entry.url]: "running" }));
    emit("sniff-ingest-request", {
      label,
      url: result.canonical_url || entry.url,
      type: result.route === "import" ? "img" : "video",
      name: result.title,
      pageUrl: location.href,
      formatId: entry.selector || undefined,
      thumbnailUrl: result.thumbnail_url || undefined,
      probeRoute: result.route,
    });
  };

  return (
    <>
      <div
        className={`panel${open ? " open" : ""}${panelDragOver ? " drag-over" : ""}`}
        {...panelDrop}
      >
        <div className="head">
          <h1>{mode === "probe" ? "链接解析" : "资源嗅探"}</h1>
          <button
            type="button"
            title="刷新"
            onClick={() => {
              if (mode === "sniff") restartSniff();
            }}
          >
            ↻
          </button>
          <button type="button" title="关闭" onClick={() => setOpen(false)}>
            ×
          </button>
        </div>

        <div className="tabs">
          <button
            type="button"
            className={mode === "sniff" ? "active" : undefined}
            onClick={() => setMode("sniff")}
          >
            嗅探
          </button>
          <button
            type="button"
            className={mode === "probe" ? "active" : undefined}
            onClick={() => setMode("probe")}
          >
            解析
          </button>
        </div>

        {mode === "sniff" ? (
          <div className="filters">
            {(
              [
                ["all", "全部"],
                ["img", "图片"],
                ["video", "视频"],
                ["audio", "音频"],
              ] as const
            ).map(([key, text]) => (
              <button
                key={key}
                type="button"
                className={filter === key ? "active" : undefined}
                onClick={() => setFilter(key)}
              >
                {text}
              </button>
            ))}
          </div>
        ) : (
          <>
            <div className="drop-hint">
              把链接拖到按钮或本面板，或粘贴后点解析
              <br />
              <strong>支持视频页 / 直链</strong>
            </div>
            <div className="filters" style={{ border: "none" }}>
              <button type="button" onClick={pasteProbe}>
                从剪贴板解析
              </button>
              <button type="button" onClick={() => setProbes([])}>
                清空
              </button>
            </div>
          </>
        )}

        <div className="list">
          {mode === "probe" ? (
            <ProbeList
              probes={probes}
              status={status}
              onSelector={(url, selector) =>
                setProbes((prev) =>
                  prev.map((p) => (p.url === url ? { ...p, selector } : p)),
                )
              }
              onIngest={ingestProbe}
              onRetry={requestProbe}
            />
          ) : (
            <SniffList
              rows={visibleSniff}
              emptyAll={items.length === 0}
              status={status}
              onIngest={ingestSniff}
            />
          )}
        </div>

        <div className="tools">
          <button type="button" disabled={toolBusy} onClick={runPageCapture}>
            整页截图
          </button>
          <button type="button" disabled={toolBusy} onClick={runRegionCapture}>
            区域截图
          </button>
          <button type="button" disabled={toolBusy} onClick={runClip}>
            保存页面
          </button>
          <button type="button" disabled={toolBusy} onClick={runSaveSelection}>
            保存选中
          </button>
        </div>
      </div>

      <button
        type="button"
        className={`fab${fabDragOver ? " drag-over" : ""}`}
        title="资源嗅探 / 拖入链接解析"
        onClick={() => setOpen((v) => !v)}
        {...fabDrop}
      >
        <span>嗅</span>
        {(badgeCount > 0 || pendingProbe > 0) && (
          <span className="badge">
            {badgeCount > 99 ? "99+" : String(badgeCount || pendingProbe)}
          </span>
        )}
      </button>

      {selBubble ? (
        <button
          type="button"
          className="sel-bubble"
          style={{ left: selBubble.x, top: selBubble.y }}
          disabled={toolBusy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => saveSelectionText(selBubble.text)}
        >
          摘录
        </button>
      ) : null}

      {toast ? (
        <div className={`toast${toast.ok ? " ok" : " err"}`}>{toast.message}</div>
      ) : null}
    </>
  );
}

function SniffList({
  rows,
  emptyAll,
  status,
  onIngest,
}: {
  rows: SniffedItem[];
  emptyAll: boolean;
  status: Record<string, IngestStatus>;
  onIngest: (item: SniffedItem) => void;
}) {
  if (!rows.length) {
    return (
      <div className="empty">
        {emptyAll ? (
          <>
            暂无嗅探到媒体资源，稍等或点刷新
            <br />
            也可切换到「解析」拖入链接
          </>
        ) : (
          "当前筛选下没有项目"
        )}
      </div>
    );
  }

  return (
    <>
      {[...rows].reverse().map((item) => {
        const st = status[item.url] ?? "idle";
        const size = formatSize(item.size);
        return (
          <div key={item.url} className="item">
            {item.kind === "img" ? (
              <img
                className="thumb"
                src={item.url}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="thumb ph">{item.kind}</div>
            )}
            <div className="meta">
              <div className="name" title={item.url}>
                {item.name}
              </div>
              <div className="sub">
                {item.kind}
                {size ? ` · ${size}` : ""}
              </div>
            </div>
            <div className="actions">
              <button
                type="button"
                className={
                  st === "done" ? "done" : st === "error" ? "err" : undefined
                }
                disabled={st === "running" || st === "done"}
                onClick={() => onIngest(item)}
              >
                {st === "running"
                  ? "…"
                  : st === "done"
                    ? "已入"
                    : st === "error"
                      ? "重试"
                      : "入库"}
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}

function ProbeList({
  probes,
  status,
  onSelector,
  onIngest,
  onRetry,
}: {
  probes: ProbeEntry[];
  status: Record<string, IngestStatus>;
  onSelector: (url: string, selector: string) => void;
  onIngest: (entry: ProbeEntry, result: ProbeResultView) => void;
  onRetry: (url: string) => void;
}) {
  if (!probes.length) {
    return (
      <div className="empty">
        把链接拖到右下角按钮或本面板
        <br />
        也可点「从剪贴板解析」
      </div>
    );
  }

  return (
    <>
      {probes.map((entry) => {
        const st = status[entry.url] ?? "idle";
        const title =
          entry.result?.title ||
          (entry.state === "pending" ? "解析中…" : entry.url);
        return (
          <div key={entry.url} className="item probe">
            {entry.result?.thumbnail_url ? (
              <img
                className="thumb"
                src={entry.result.thumbnail_url}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="thumb ph">
                {entry.state === "pending" ? "…" : entry.result?.kind || "link"}
              </div>
            )}
            <div className="probe-body meta">
              <div className="name" title={entry.url}>
                {title}
              </div>
              <div className="sub">
                {hostOf(entry.url)}
                {entry.result?.duration_ms
                  ? ` · ${formatDuration(entry.result.duration_ms)}`
                  : ""}
                {entry.result?.provider ? ` · ${entry.result.provider}` : ""}
              </div>

              {entry.state === "error" && entry.error ? (
                <div className="err">{entry.error}</div>
              ) : null}

              {entry.state === "ok" && entry.result ? (
                <>
                  {(entry.result.formats?.length ?? 0) > 0 &&
                    entry.result.route !== "import" && (
                      <div className="format-list">
                        {entry.result.formats.slice(0, 12).map((fmt) => (
                          <label key={fmt.selector}>
                            <input
                              type="radio"
                              name={`fmt-${hash(entry.url)}`}
                              value={fmt.selector}
                              checked={fmt.selector === entry.selector}
                              onChange={() =>
                                onSelector(entry.url, fmt.selector)
                              }
                            />
                            {fmt.label || fmt.selector}
                          </label>
                        ))}
                      </div>
                    )}
                  <div className="probe-actions">
                    <button
                      type="button"
                      className={
                        st === "done"
                          ? "done"
                          : st === "error"
                            ? "err"
                            : undefined
                      }
                      disabled={st === "running" || st === "done"}
                      onClick={() => onIngest(entry, entry.result!)}
                    >
                      {st === "running"
                        ? "处理中…"
                        : st === "done"
                          ? "已提交"
                          : st === "error"
                            ? "重试下载"
                            : entry.result.route === "import"
                              ? "入库图片"
                              : "下载"}
                    </button>
                    <button
                      type="button"
                      style={{
                        background: "transparent",
                        border: "1px solid rgba(255,255,255,0.15)",
                        color: "#9aa0a6",
                      }}
                      onClick={() => onRetry(entry.url)}
                    >
                      重新解析
                    </button>
                  </div>
                </>
              ) : null}

              {entry.state === "error" ? (
                <div className="probe-actions">
                  <button
                    type="button"
                    className="err"
                    onClick={() => onRetry(entry.url)}
                  >
                    重试
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </>
  );
}
