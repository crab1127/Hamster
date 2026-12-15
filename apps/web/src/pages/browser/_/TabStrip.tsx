import { translate } from "@/i18n";
import { useState } from "react";
import { Home, Plus, X } from "lucide-react";
import { useBrowserTabStore, type BrowserTab } from "./tabStore";
import {
  openStripContextMenu,
  openTabContextMenu,
} from "./tabContextMenu";
import { ModuleHeader } from "@/components";

function TabFavicon({ tab }: { tab: BrowserTab }) {
  const [broken, setBroken] = useState(false);

  if (tab.kind === "home") {
    return <Home className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }

  if (tab.faviconUrl && !broken) {
    return (
      <img
        src={tab.faviconUrl}
        alt=""
        className="size-3.5 shrink-0 rounded-sm"
        draggable={false}
        onError={() => setBroken(true)}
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

function TabChip({
  tab,
  active,
  onSelect,
  onClose,
}: {
  tab: BrowserTab;
  active: boolean;
  onSelect: () => void;
  onClose: () => void;
}) {
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={0}
      onClick={onSelect}
      onContextMenu={(e) => openTabContextMenu(e, tab.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      className={
        "group relative flex h-7 max-w-45 min-w-10 shrink-0 cursor-default items-center gap-1.5 rounded-md px-2.5 text-[12px] transition-colors " +
        (active
          ? "bg-accent text-foreground"
          : "bg-transparent text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground")
      }
    >
      <TabFavicon tab={tab} />
      <span className="min-w-0 flex-1 truncate">{tab.title}</span>
      {tab.closable ? (
        <button
          type="button"
          aria-label={translate("关闭 {{p0}}", { p0: tab.title })}
          className="flex size-4 shrink-0 items-center justify-center rounded-sm opacity-0 transition-opacity hover:bg-muted group-hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        >
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

export function TabStrip() {
  const tabs = useBrowserTabStore((s) => s.tabs);
  const activeTabId = useBrowserTabStore((s) => s.activeTabId);
  const setActive = useBrowserTabStore((s) => s.setActive);
  const closeTab = useBrowserTabStore((s) => s.closeTab);
  const openHomeTab = useBrowserTabStore((s) => s.openHomeTab);

  return (
    <ModuleHeader>
      <div
        role="tablist"
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-none"
        onContextMenu={openStripContextMenu}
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
            onSelect={() => setActive(tab.id)}
            onClose={() => closeTab(tab.id)}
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
