import { translate } from "@/i18n";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  classifyDropUrl,
  currentCookie,
  emit,
  fileNameFromUrl,
  probeTaskRequest,
  readDroppedTarget,
  readDroppedText,
  withPageCookie,
} from "./bridge";
import { extractClip } from "./clip";
import {
  countByKindWithFilters,
  filterMedia,
  isTiny,
  sortMedia,
} from "./filter";
import { FilterBar, FilterEmpty } from "./FilterBar";
import { MediaCard } from "./MediaCard";
import {
  clampGeometry,
  defaultGeometry,
  loadGeometry,
  saveGeometry,
  type PanelGeometry,
} from "./panelGeometry";
import {
  applyProbeResult,
  beginProbeRequest,
  ProbePanel,
  usePendingProbeCount,
  useProbeCount,
} from "./ProbePanel";
import { startSniffer } from "./sniff";
import {
  DEFAULT_FILTER,
  selectionScopeKey,
  type IngestState,
  type MediaFilter,
  type ProbeEntry,
  type ProbeResultView,
  type SniffedItem,
  type SortKey,
} from "./types";

const IDLE: IngestState = { phase: "idle" };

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
  const [status, setStatus] = useState<Record<string, IngestState>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<MediaFilter>(DEFAULT_FILTER);
  const [sort, setSort] = useState<SortKey>("default");
  const [filterDrawer, setFilterDrawer] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [fabDragOver, setFabDragOver] = useState(false);
  const [panelDragOver, setPanelDragOver] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [selBubble, setSelBubble] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const [geom, setGeom] = useState<PanelGeometry>(() => loadGeometry());
  const [moving, setMoving] = useState<"drag" | "resize" | null>(null);

  const stopSniffRef = useRef<(() => void) | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scopeRef = useRef(selectionScopeKey(filter, sort));
  const geomRef = useRef(geom);
  const moveRef = useRef<{
    mode: "drag" | "resize";
    startX: number;
    startY: number;
    origin: PanelGeometry;
  } | null>(null);

  const probeCount = useProbeCount();
  const pendingProbe = usePendingProbeCount();

  const pageUrl = typeof location !== "undefined" ? location.href : "";
  const pageTitle = typeof document !== "undefined" ? document.title : "";

  useEffect(() => {
    geomRef.current = geom;
  }, [geom]);

  // 视图/筛选变化 → 清空选中（解决全选与类型切换冲突）。
  useEffect(() => {
    const next = selectionScopeKey(filter, sort);
    if (scopeRef.current !== next) {
      scopeRef.current = next;
      setSelected(new Set());
    }
  }, [filter, sort]);

  // 窗口变化时把面板夹回可视区。
  useEffect(() => {
    const onResize = () => setGeom((g) => clampGeometry(g));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const persistGeom = useCallback((next: PanelGeometry) => {
    const clamped = clampGeometry(next);
    setGeom(clamped);
    saveGeometry(clamped);
  }, []);

  const resetGeom = useCallback(() => {
    persistGeom(defaultGeometry());
  }, [persistGeom]);

  const onHeadPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".head-actions")) return;
    e.preventDefault();
    moveRef.current = {
      mode: "drag",
      startX: e.clientX,
      startY: e.clientY,
      origin: { ...geomRef.current },
    };
    setMoving("drag");
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onResizePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    moveRef.current = {
      mode: "resize",
      startX: e.clientX,
      startY: e.clientY,
      origin: { ...geomRef.current },
    };
    setMoving("resize");
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onMovePointerMove = (e: ReactPointerEvent) => {
    const sess = moveRef.current;
    if (!sess) return;
    const dx = e.clientX - sess.startX;
    const dy = e.clientY - sess.startY;
    if (sess.mode === "drag") {
      setGeom(
        clampGeometry({
          ...sess.origin,
          x: sess.origin.x + dx,
          y: sess.origin.y + dy,
        }),
      );
    } else {
      setGeom(
        clampGeometry({
          ...sess.origin,
          w: sess.origin.w + dx,
          h: sess.origin.h + dy,
        }),
      );
    }
  };

  const onMovePointerUp = (e: ReactPointerEvent) => {
    if (!moveRef.current) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
    moveRef.current = null;
    setMoving(null);
    saveGeometry(geomRef.current);
  };

  const requestProbe = useCallback(
    (url: string) => {
      beginProbeRequest(url, pageUrl);
      setMode("probe");
      setOpen(true);
      setFilterDrawer(false);
      setToolsOpen(false);
      emit("sniff-probe-request", {
        label,
        url,
        pageUrl,
        cookie: currentCookie(),
      });
    },
    [label, pageUrl],
  );

  /** 只负责启停外部嗅探订阅，不触碰组件 state（effect 挂载时调用）。 */
  const startSniff = useCallback(() => {
    stopSniffRef.current?.();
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

  /** 用户点「重新嗅探」：清空旧结果后重启订阅。 */
  const restartSniff = useCallback(() => {
    setItems([]);
    setStatus({});
    setSelected(new Set());
    startSniff();
  }, [startSniff]);

  useEffect(() => {
    startSniff();
    return () => {
      stopSniffRef.current?.();
      stopSniffRef.current = null;
    };
  }, [startSniff]);

  const showToast = useCallback((ok: boolean, message: string) => {
    setToast({ ok, message });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    window.__HDM_SNIFF_INGEST_RESULT__ = (payload) => {
      if (!payload?.url) return;
      const message = payload.message?.trim() || undefined;
      setStatus((prev) => ({
        ...prev,
        [payload.url]: payload.ok
          ? { phase: "done", message }
          : { phase: "error", message: message || translate("入库失败") },
      }));
      if (!payload.ok) {
        setBatchBusy(false);
        showToast(false, message || translate("入库失败"));
      } else if (message) {
        showToast(true, message);
      }
    };
    window.__HDM_SNIFF_PROBE_RESULT__ = (payload) => {
      if (!payload?.url) return;
      applyProbeResult(payload.url, payload);
    };
    window.__HDM_TOOL_RESULT__ = (payload) => {
      setToolBusy(false);
      showToast(
        Boolean(payload?.ok),
        payload?.message || (payload?.ok ? translate("完成") : translate("失败")),
      );
    };
    return () => {
      delete window.__HDM_SNIFF_INGEST_RESULT__;
      delete window.__HDM_SNIFF_PROBE_RESULT__;
      delete window.__HDM_TOOL_RESULT__;
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [showToast]);

  const runPageCapture = () => {
    setToolsOpen(false);
    setOpen(false);
    setToolBusy(true);
    emit("capture-page-request", {
      label,
      pageUrl,
      title: pageTitle,
    });
  };

  const runRegionCapture = () => {
    setToolsOpen(false);
    setOpen(false);
    setToolBusy(true);
    emit("capture-region-request", {
      label,
      pageUrl,
      title: pageTitle,
    });
  };

  const runClip = () => {
    const extracted = extractClip();
    if (!extracted.ok) {
      showToast(false, extracted.error);
      return;
    }
    setToolsOpen(false);
    setOpen(false);
    setToolBusy(true);
    emit("clip-request", {
      label,
      pageUrl,
      title: extracted.title || pageTitle,
      markdown: extracted.markdown,
      images: extracted.images,
    });
  };

  const saveSelectionText = useCallback(
    (text: string) => {
      const content = text.trim();
      if (!content) {
        showToast(false, translate("请先选中一段文字"));
        return;
      }
      setSelBubble(null);
      setToolsOpen(false);
      setToolBusy(true);
      emit("text-request", {
        label,
        pageUrl,
        title: pageTitle,
        content,
      });
    },
    [label, pageTitle, pageUrl, showToast],
  );

  const runSaveSelection = () => {
    const text = window.getSelection()?.toString() ?? "";
    saveSelectionText(text);
  };

  useEffect(() => {
    const onMouseUp = () => {
      window.setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? "";
        if (!text || text.length < 2 || !sel || sel.rangeCount === 0) {
          setSelBubble(null);
          return;
        }
        const anchor = sel.anchorNode;
        if (anchor) {
          const el =
            anchor.nodeType === Node.ELEMENT_NODE
              ? (anchor as Element)
              : anchor.parentElement;
          if (el?.closest?.("[data-hdm-sniff-overlay]")) return;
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
          if (!e.dataTransfer) return;
          const dropped = readDroppedTarget(e.dataTransfer);
          if (dropped) {
            const url = dropped.url;
            const kind = dropped.fromImage ? "image" : classifyDropUrl(url);
            if (kind === "stream" || kind === "magnet" || kind === "torrent") {
              showToast(
                false,
                kind === "stream"
                  ? translate("流媒体分片请拖入页面链接到「解析」")
                  : translate("种子/磁力下载尚未开启"),
              );
              return;
            }
            if (kind === "image" || kind === "media") {
              setOpen(true);
              setMode("sniff");
              setStatus((prev) => ({
                ...prev,
                [url]: { phase: "running" },
              }));
              emit("sniff-ingest-request", {
                label,
                url,
                request: {
                  kind: "direct",
                  selection: {
                    url,
                    referer: pageUrl || undefined,
                    file_name: fileNameFromUrl(url),
                    cookie: currentCookie(),
                  },
                },
              });
              return;
            }
            setOpen(true);
            setMode("probe");
            requestProbe(url);
            return;
          }
          const text = readDroppedText(e.dataTransfer);
          if (text) saveSelectionText(text);
        },
      };
    },
    [label, pageUrl, requestProbe, saveSelectionText, showToast],
  );

  const fabDrop = useMemo(
    () => makeDropHandlers(setFabDragOver),
    [makeDropHandlers],
  );
  const panelDrop = useMemo(
    () => makeDropHandlers(setPanelDragOver),
    [makeDropHandlers],
  );

  const onMeasured = useCallback(
    (url: string, width: number, height: number) => {
      setItems((prev) =>
        prev.map((item) =>
          item.url === url &&
          (item.width !== width || item.height !== height)
            ? { ...item, width, height }
            : item,
        ),
      );
    },
    [],
  );

  const viewCounts = useMemo(
    () => countByKindWithFilters(items, filter),
    [items, filter],
  );
  const tinyCount = useMemo(() => items.filter(isTiny).length, [items]);
  const visible = useMemo(
    () => sortMedia(filterMedia(items, filter), sort),
    [items, filter, sort],
  );

  const visibleUrls = useMemo(
    () =>
      visible
        .filter((item) => !/\.(m3u8|mpd|m4s|ts)(\?|$)/i.test(item.url))
        .map((item) => item.url),
    [visible],
  );
  const allVisibleSelected =
    visibleUrls.length > 0 && visibleUrls.every((url) => selected.has(url));
  const selectedCount = selected.size;
  const doneCount = useMemo(
    () => items.filter((i) => status[i.url]?.phase === "done").length,
    [items, status],
  );

  const toggleSelect = useCallback((url: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  }, []);

  const selectMany = useCallback((urls: string[], checked: boolean) => {
    setSelected(() => {
      if (!checked) return new Set();
      return new Set(urls);
    });
  }, []);

  const ingestOne = useCallback(
    (item: SniffedItem) => {
      if (classifyDropUrl(item.url) === "stream") {
        showToast(false, translate("流媒体分片无法直下，请用页面链接在「解析」下载"));
        return;
      }
      setStatus((prev) => ({
        ...prev,
        [item.url]: { phase: "running" },
      }));
      emit("sniff-ingest-request", {
        label,
        url: item.url,
        request: {
          kind: "direct",
          selection: {
            url: item.url,
            referer: item.pageUrl || pageUrl || undefined,
            file_name: item.name || undefined,
            cookie: currentCookie(),
          },
        },
      });
    },
    [label, pageUrl, showToast],
  );

  const importSelected = useCallback(() => {
    const targets = items.filter((item) => {
      if (!selected.has(item.url)) return false;
      const phase = status[item.url]?.phase;
      return phase !== "done" && phase !== "running";
    });
    if (!targets.length) return;
    setBatchBusy(true);
    for (const item of targets) ingestOne(item);
    window.setTimeout(() => setBatchBusy(false), 400);
  }, [ingestOne, items, selected, status]);

  const ingestProbe = useCallback(
    (entry: ProbeEntry, result: ProbeResultView) => {
      const request = probeTaskRequest(result, entry.selector, pageUrl || undefined);
      if (!request) {
        showToast(
          false,
          result.kind === "ytdlp" && result.content.is_live && !result.content.is_playlist
            ? translate("这条直播格式没有拉流地址，请重新解析后再录制")
            : translate("种子请在素材库采集页上传 .torrent 文件"),
        );
        return;
      }
      setStatus((prev) => ({
        ...prev,
        [entry.url]: { phase: "running" },
      }));
      emit("sniff-ingest-request", {
        label,
        url: entry.url,
        request: withPageCookie(request, currentCookie()),
      });
    },
    [label, pageUrl, showToast],
  );

  const ingestDirect = useCallback(
    (url: string, itemLabel: string) => {
      setStatus((prev) => ({
        ...prev,
        [url]: { phase: "running" },
      }));
      emit("sniff-ingest-request", {
        label,
        url,
        request: {
          kind: "direct",
          selection: {
            url,
            referer: pageUrl || undefined,
            file_name: itemLabel || fileNameFromUrl(url),
            cookie: currentCookie(),
          },
        },
      });
    },
    [label, pageUrl],
  );

  const setFilterAndCloseConflict = useCallback((next: MediaFilter) => {
    setFilter(next);
  }, []);

  const badgeCount = mode === "probe" ? probeCount : items.length;
  const sniffing = mode === "sniff";

  return (
    <>
      <div
        className={`panel${open ? " open" : ""}${panelDragOver ? " drag-over" : ""}${
          moving === "drag" ? " dragging" : ""
        }${moving === "resize" ? " resizing" : ""}`}
        style={{
          left: geom.x,
          top: geom.y,
          width: geom.w,
          height: geom.h,
        }}
        {...panelDrop}
      >
        <header
          className="head"
          onPointerDown={onHeadPointerDown}
          onPointerMove={onMovePointerMove}
          onPointerUp={onMovePointerUp}
          onPointerCancel={onMovePointerUp}
        >
          <div className="head-main">
            <div className="head-title">
              <LogoMark />
              <h1>MediaForge</h1>
            </div>
            <p className="page" title={pageUrl}>
              {pageTitle || pageUrl || translate("当前页")}
            </p>
          </div>
          <div className="head-actions">
            {sniffing && (
              <button
                type="button"
                title={translate("重新嗅探")}
                onClick={() => restartSniff()}
              >
                ↻
              </button>
            )}
            <button
              type="button"
              title={translate("复位位置与大小")}
              onClick={resetGeom}
            >
              ⌂
            </button>
            <button
              type="button"
              title={translate("关闭")}
              onClick={() => {
                setOpen(false);
                setToolsOpen(false);
                setFilterDrawer(false);
              }}
            >
              ×
            </button>
          </div>
        </header>

        <div className="tabs">
          <button
            type="button"
            className={mode === "sniff" ? "active" : undefined}
            aria-pressed={mode === "sniff"}
            onClick={() => {
              setMode("sniff");
              setToolsOpen(false);
            }}
          >
            {" "}{translate("嗅探")}{" "}</button>
          <button
            type="button"
            className={mode === "probe" ? "active" : undefined}
            aria-pressed={mode === "probe"}
            onClick={() => {
              setMode("probe");
              setFilterDrawer(false);
              setToolsOpen(false);
            }}
          >
            {" "}{translate("解析")}{" "}</button>
        </div>

        {sniffing && items.length > 0 && (
          <FilterBar
            filter={filter}
            onChange={setFilterAndCloseConflict}
            sort={sort}
            onSortChange={setSort}
            counts={viewCounts}
            tinyCount={tinyCount}
            shown={visible.length}
            selectedCount={selectedCount}
            allVisibleSelected={allVisibleSelected}
            batchBusy={batchBusy}
            drawerOpen={filterDrawer}
            onDrawerOpenChange={setFilterDrawer}
            onSelectAll={(checked) => selectMany(visibleUrls, checked)}
            onClearSelection={() => setSelected(new Set())}
            onImportSelected={importSelected}
          />
        )}

        {!sniffing ? (
          <ProbePanel
            pageUrl={pageUrl}
            pageTitle={pageTitle}
            status={status}
            busy={batchBusy}
            onRequestProbe={requestProbe}
            onIngest={ingestProbe}
            onIngestDirect={ingestDirect}
          />
        ) : (
          <div className="body">
            {items.length === 0 && (
              <div className="empty">
                <div className="title">{translate("这一页还没有嗅探到素材")}</div>
                <p className="desc">
                  {" "}{translate("稍等或点刷新；播放器内联流请切到「解析」点「解析本页」。")}{" "}</p>
              </div>
            )}

            {items.length > 0 && visible.length === 0 && (
              <FilterEmpty
                onClear={() => {
                  setFilter({ ...DEFAULT_FILTER, kind: filter.kind });
                  setSort("default");
                }}
              />
            )}

            {visible.length > 0 && (
              <ul className="grid">
                {visible.map((item) => (
                  <MediaCard
                    key={item.url}
                    item={item}
                    selected={selected.has(item.url)}
                    state={status[item.url] ?? IDLE}
                    onToggle={toggleSelect}
                    onIngest={ingestOne}
                    measured={onMeasured}
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        <footer className="foot">
          <div className="foot-stats">
            {sniffing
              ? `${translate("共 {{p0}} 条", { p0: items.length })}${
                  visible.length !== items.length
                    ? translate(" · 显示 {{p0}}", { p0: visible.length })
                    : ""
                }${doneCount > 0 ? translate(" · 已入库 {{p0}}", { p0: doneCount }) : ""}`
              : translate("解析 {{p0}}", { p0: probeCount })}
          </div>
          <div className="foot-right">
            <button
              type="button"
              className="btn-ghost"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((v) => !v)}
            >
              {" "}{translate("工具 ▾")}{" "}</button>
            {toolsOpen && (
              <div className="tools-menu" role="menu">
                <button
                  type="button"
                  disabled={toolBusy}
                  onClick={runPageCapture}
                >
                  {" "}{translate("整页截图")}{" "}</button>
                <button
                  type="button"
                  disabled={toolBusy}
                  onClick={runRegionCapture}
                >
                  {" "}{translate("区域截图")}{" "}</button>
                <button type="button" disabled={toolBusy} onClick={runClip}>
                  {" "}{translate("保存页面")}{" "}</button>
                <button
                  type="button"
                  disabled={toolBusy}
                  onClick={runSaveSelection}
                >
                  {" "}{translate("保存选中")}{" "}</button>
              </div>
            )}
          </div>
        </footer>

        <div
          className="resize-handle"
          title={translate("拖动调整大小")}
          onPointerDown={onResizePointerDown}
          onPointerMove={onMovePointerMove}
          onPointerUp={onMovePointerUp}
          onPointerCancel={onMovePointerUp}
        />
      </div>

      <button
        type="button"
        className={`fab${fabDragOver ? " drag-over" : ""}`}
        title={translate("资源嗅探 / 拖入链接解析")}
        onClick={() => {
          setOpen((v) => !v);
          setToolsOpen(false);
        }}
        {...fabDrop}
      >
        <span>{translate("嗅")}</span>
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
          {" "}{translate("摘录")}{" "}</button>
      ) : null}

      {toast ? (
        <div className={`toast${toast.ok ? " ok" : " err"}`}>
          {toast.message}
        </div>
      ) : null}
    </>
  );
}

/**
 * 软件标识（内联 SVG）。
 *
 * 浮层注入到任意站点页面，不能用 `/logo.svg` 这种同源路径，所以直接内联；
 * 黑色星标放在白色圆角底板上，深色面板里才看得清。
 */
function LogoMark() {
  return (
    <svg className="logo-mark" viewBox="0 0 400 400" aria-hidden="true">
      <rect
        x="2"
        y="2"
        width="396"
        height="396"
        rx="88"
        fill="#FFFFFF"
        stroke="#121212"
        strokeOpacity="0.06"
        strokeWidth="4"
      />
      <g transform="translate(200,200) scale(0.9)">
        <path
          d="M 0 -230 L 46 -46 L 230 0 L 46 46 L 0 230 L -46 46 L -230 0 L -46 -46 Z"
          fill="#121212"
          stroke="#121212"
          strokeWidth="9"
          strokeLinejoin="round"
          transform="rotate(45)"
        />
        <circle cx="0" cy="0" r="54" fill="#FF521F" />
      </g>
    </svg>
  );
}
