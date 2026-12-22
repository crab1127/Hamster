import { translate } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import {
  CircleAlert,
  Home,
  Loader2,
  Plus,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useBrowserTabStore, type BrowserTab } from "./tabStore";
import {
  openStripContextMenu,
  openTabContextMenu,
} from "./tabContextMenu";
import { setEmbeddedWebviewMuted } from "./history";
import { ModuleHeader } from "@/components";

/** 图标候选链：站点自身 /favicon.ico（同源、通常最快）→ favicon.im → 持久化的 faviconUrl */
function faviconSources(tab: BrowserTab): string[] {
  const out: string[] = [];
  if (tab.url) {
    try {
      const u = new URL(tab.url);
      if (u.protocol === "http:" || u.protocol === "https:") {
        out.push(`${u.origin}/favicon.ico`);
        out.push(`https://favicon.im/${u.hostname}`);
      }
    } catch {
      // 非法 URL 直接走 letter 兜底
    }
  }
  if (
    tab.faviconUrl &&
    !tab.faviconUrl.includes("google.com/s2/favicons") &&
    !out.includes(tab.faviconUrl)
  ) {
    out.push(tab.faviconUrl);
  }
  return out;
}

function TabFavicon({ tab }: { tab: BrowserTab }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());

  if (tab.kind === "home") {
    return <Home className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }

  const src = faviconSources(tab).find((s) => !failed.has(s));
  if (src) {
    return (
      <img
        key={src}
        src={src}
        alt=""
        className="size-3.5 shrink-0 rounded-sm"
        draggable={false}
        onError={() => setFailed((prev) => new Set(prev).add(src))}
      />
    );
  }

  const letter = (tab.title || "?").trim().slice(0, 1).toUpperCase();
  return (
    <span
      className="flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-muted text-[9px] font-semibold text-muted-foreground"
      aria-hidden
    >
      {letter}
    </span>
  );
}

interface TabChipProps {
  tab: BrowserTab;
  active: boolean;
  dragging: boolean;
  onSelect: () => void;
  onClose: () => void;
  onMuteToggle: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}

function TabChip({
  tab,
  active,
  dragging,
  onSelect,
  onClose,
  onMuteToggle,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: TabChipProps) {
  const loading = useBrowserTabStore((s) => s.tabLoading[tab.id] ?? false);
  const error = useBrowserTabStore((s) => s.tabError[tab.id]);
  const showSpinner = loading && !error;

  const tooltip = error ? `${tab.title}\n${error}` : tab.title;

  const moveFocusByKey = (key: string) => {
    const { tabs, setActive } = useBrowserTabStore.getState();
    const idx = tabs.findIndex((t) => t.id === tab.id);
    if (idx < 0 || tabs.length === 0) return;
    let nextIdx: number | null = null;
    if (key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (key === "Home") nextIdx = 0;
    else if (key === "End") nextIdx = tabs.length - 1;
    if (nextIdx == null) return;
    const next = tabs[nextIdx]!;
    setActive(next.id);
    requestAnimationFrame(() => {
      document.getElementById(`browser-tab-${next.id}`)?.focus();
    });
  };

  return (
    // 浏览器式标签：等分剩余宽度，最少 min-w-10（仅图标）、最多 max-w-45；
    // 标签数量变多时一起收缩，不再横向滚动。自身作为容器，供内部按宽度隐藏标题/关闭按钮。
    <div
      id={`browser-tab-${tab.id}`}
      role="tab"
      aria-selected={active}
      aria-controls={`browser-tabpanel-${tab.id}`}
      aria-label={tab.title}
      title={tooltip}
      tabIndex={active ? 0 : -1}
      draggable
      onClick={onSelect}
      onAuxClick={(e) => {
        // 中键关闭
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      onMouseDown={(e) => {
        // 阻止中键自动滚动
        if (e.button === 1) e.preventDefault();
      }}
      onContextMenu={(e) => openTabContextMenu(e, tab.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        } else if (
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "Home" ||
          e.key === "End"
        ) {
          e.preventDefault();
          moveFocusByKey(e.key);
        }
      }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={
        "@container/tab group relative flex h-7 max-w-45 min-w-10 flex-1 cursor-default items-center rounded-md text-[12px] transition-colors " +
        (dragging ? "opacity-45 " : "") +
        (active
          ? "bg-accent text-foreground"
          : "bg-transparent text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground")
      }
    >
      <div className="flex h-full w-full items-center gap-1.5 px-2.5 @max-[64px]/tab:gap-0 @max-[64px]/tab:justify-center @max-[64px]/tab:px-0">
        {error ? (
          <CircleAlert
            className="size-3.5 shrink-0 text-destructive"
            aria-hidden
          />
        ) : showSpinner ? (
          <Loader2
            className="size-3.5 shrink-0 animate-spin text-muted-foreground"
            aria-hidden
          />
        ) : (
          <TabFavicon tab={tab} />
        )}
        <span className="min-w-0 flex-1 truncate @max-[64px]/tab:hidden">{tab.title}</span>
        {tab.audioPlaying ? (
          <button
            type="button"
            aria-label={tab.audioMuted ? translate("取消静音") : translate("静音此标签页")}
            title={tab.audioMuted ? translate("取消静音") : translate("静音此标签页")}
            className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground @max-[88px]/tab:hidden"
            onClick={(e) => {
              e.stopPropagation();
              onMuteToggle();
            }}
          >
            {tab.audioMuted ? (
              <VolumeX className="size-3" />
            ) : (
              <Volume2 className="size-3" />
            )}
          </button>
        ) : null}
        {tab.closable ? (
          <button
            type="button"
            aria-label={translate("关闭 {{p0}}", { p0: tab.title })}
            className={
              "flex size-4 shrink-0 items-center justify-center rounded-sm transition-opacity hover:bg-muted " +
              (active
                ? "opacity-100 "
                : "opacity-0 group-hover:opacity-100 @max-[88px]/tab:hidden ")
            }
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            <X className="size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function TabStrip() {
  const tabs = useBrowserTabStore((s) => s.tabs);
  const activeTabId = useBrowserTabStore((s) => s.activeTabId);
  const setActive = useBrowserTabStore((s) => s.setActive);
  const closeTab = useBrowserTabStore((s) => s.closeTab);
  const openHomeTab = useBrowserTabStore((s) => s.openHomeTab);
  const moveTabTo = useBrowserTabStore((s) => s.moveTabTo);
  const setMuted = useBrowserTabStore((s) => s.setMuted);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragIdRef = useRef<string | null>(null);

  // 标签多到溢出时，把当前激活标签滚进可视区域（新开标签在末尾）
  useEffect(() => {
    document
      .getElementById(`browser-tab-${activeTabId}`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  const toggleMute = (tab: BrowserTab) => {
    const next = !tab.audioMuted;
    setMuted(tab.id, next);
    void setEmbeddedWebviewMuted(tab.id, next).catch(() => {});
  };

  return (
    <ModuleHeader>
      <div
        role="tablist"
        aria-label={translate("标签页")}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-none"
        onContextMenu={openStripContextMenu}
        onMouseDown={(e) => {
          // 空白区域：第一次按下交给 Tauri 拖动窗口；双击的第二次按下拦下来，
          // 避免原生“双击拖拽区最大化”，改由下方 onDoubleClick 新建标签页。
          if (e.button !== 0) return;
          const target = e.target as Element | null;
          if (target?.closest('[role="tab"],button')) return;
          if (e.detail >= 2) e.stopPropagation();
        }}
        onDoubleClick={(e) => {
          const target = e.target as Element | null;
          if (target?.closest('[role="tab"],button')) return;
          e.preventDefault();
          e.stopPropagation();
          openHomeTab();
        }}
        onWheel={(e) => {
          if (e.deltaY === 0) return;
          e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {tabs.map((tab) => (
          <TabChip
            key={tab.id}
            tab={tab}
            active={tab.id === activeTabId}
            dragging={draggingId === tab.id}
            onSelect={() => setActive(tab.id)}
            onClose={() => closeTab(tab.id)}
            onMuteToggle={() => toggleMute(tab)}
            onDragStart={(e) => {
              dragIdRef.current = tab.id;
              setDraggingId(tab.id);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", tab.id);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              const src = dragIdRef.current;
              if (src && src !== tab.id) {
                e.dataTransfer.dropEffect = "move";
                moveTabTo(src, tab.id);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
            }}
            onDragEnd={() => {
              dragIdRef.current = null;
              setDraggingId(null);
            }}
          />
        ))}
        <button
          type="button"
          aria-label={translate("新建标签页")}
          title={translate("新建标签页")}
          className="mb-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          onClick={() => openHomeTab()}
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </ModuleHeader>
  );
}
