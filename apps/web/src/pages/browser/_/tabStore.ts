import { translate } from "@/i18n";
/** 浏览器模块内 Tab 状态（首页 / 网页）。 */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type BrowserTabKind = "home" | "webview";

export interface BrowserTab {
  id: string;
  kind: BrowserTabKind;
  title: string;
  closable: boolean;
  url?: string;
  faviconUrl?: string;
  audioPlaying?: boolean;
  audioMuted?: boolean;
  /** 页面缩放比例，1 = 100% */
  zoom?: number;
}

interface BrowserTabStore {
  tabs: BrowserTab[];
  activeTabId: string;
  /** 各 tab 是否在加载 / 出错（非持久化） */
  tabLoading: Record<string, boolean>;
  tabError: Record<string, string>;
  /** 最近关闭的标签（非持久化，最多 20 个，末尾最新） */
  closedTabs: BrowserTab[];
  openHomeTab: () => string;
  openWebviewTab: (url: string, title?: string) => string;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeTabsToTheRight: (id: string) => void;
  reopenClosedTab: () => string | undefined;
  duplicateTab: (id: string) => string | undefined;
  moveTabTo: (draggedId: string, targetId: string) => void;
  setActive: (id: string) => void;
  updateUrl: (id: string, url: string) => void;
  updateTitle: (id: string, title: string) => void;
  updateAudio: (id: string, audio: { playing: boolean; muted: boolean }) => void;
  setMuted: (id: string, muted: boolean) => void;
  setZoom: (id: string, zoom: number) => void;
  setTabLoading: (id: string, loading: boolean) => void;
  setTabError: (id: string, error: string | null) => void;
}

const STORAGE_KEY = "hdm-assets:browser-tabs";
const MAX_CLOSED = 20;

/** 短时去重：JS emit + Rust on_new_window 可能连发同一 URL */
const recentOpen = new Map<string, number>();
const OPEN_DEDUP_MS = 600;

function newId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeOpenKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString();
  } catch {
    return url.trim();
  }
}

function titleFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url.slice(0, 40) || translate("新标签页");
  }
}

/** 站点图标源：favicon.im 国内可直连（原先的 google.com/s2/favicons 在国内不可达） */
function faviconForUrl(url: string): string | undefined {
  try {
    const host = new URL(url).hostname;
    return `https://favicon.im/${host}`;
  } catch {
    return undefined;
  }
}

function pushClosed(closed: BrowserTab[], removed: BrowserTab[]): BrowserTab[] {
  if (removed.length === 0) return closed;
  const next = [...closed, ...removed];
  return next.length > MAX_CLOSED ? next.slice(next.length - MAX_CLOSED) : next;
}

function makeHomeTab(): BrowserTab {
  return {
    id: newId("home"),
    kind: "home",
    title: translate("首页"),
    closable: true,
  };
}

const initialHome = makeHomeTab();

export const useBrowserTabStore = create<BrowserTabStore>()(
  persist(
    (set, get) => ({
      tabs: [initialHome],
      activeTabId: initialHome.id,
      tabLoading: {},
      tabError: {},
      closedTabs: [],

      openHomeTab: () => {
        const tab = makeHomeTab();
        set((s) => ({
          tabs: [...s.tabs, tab],
          activeTabId: tab.id,
        }));
        return tab.id;
      },

      openWebviewTab: (url, title) => {
        const key = normalizeOpenKey(url);
        const now = Date.now();
        const prevAt = recentOpen.get(key);
        if (prevAt != null && now - prevAt < OPEN_DEDUP_MS) {
          // 命中去重：激活已有同 URL Tab；若原 Tab 已关则照常新建（不再静默吞掉）
          const existing = get().tabs.find(
            (t) => t.kind === "webview" && t.url && normalizeOpenKey(t.url) === key,
          );
          if (existing) {
            set({ activeTabId: existing.id });
            return existing.id;
          }
        } else {
          recentOpen.set(key, now);
        }
        for (const [k, at] of recentOpen) {
          if (now - at > OPEN_DEDUP_MS * 4) recentOpen.delete(k);
        }

        const tab: BrowserTab = {
          id: newId("browser"),
          kind: "webview",
          title: title?.trim() || titleFromUrl(url),
          closable: true,
          url,
          faviconUrl: faviconForUrl(url),
        };
        set((s) => ({
          tabs: [...s.tabs, tab],
          activeTabId: tab.id,
        }));
        return tab.id;
      },

      closeTab: (id) => {
        const { tabs, activeTabId, closedTabs } = get();
        const idx = tabs.findIndex((t) => t.id === id);
        if (idx < 0) return;
        const closing = tabs[idx]!;
        const nextTabs = tabs.filter((t) => t.id !== id);
        const nextClosed = closing.closable ? pushClosed(closedTabs, [closing]) : closedTabs;
        if (nextTabs.length === 0) {
          const home = makeHomeTab();
          set({
            tabs: [home],
            activeTabId: home.id,
            closedTabs: nextClosed,
          });
          return;
        }
        let nextActive = activeTabId;
        if (activeTabId === id) {
          const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)]!;
          nextActive = fallback.id;
        }
        set({ tabs: nextTabs, activeTabId: nextActive, closedTabs: nextClosed });
      },

      closeOtherTabs: (id) => {
        const { tabs, activeTabId, closedTabs } = get();
        if (!tabs.some((t) => t.id === id)) return;
        const removed = tabs.filter((t) => t.id !== id && t.closable);
        const nextTabs = tabs.filter((t) => t.id === id || !t.closable);
        if (nextTabs.length === tabs.length) return;
        const nextActive = nextTabs.some((t) => t.id === activeTabId)
          ? activeTabId
          : id;
        set({
          tabs: nextTabs,
          activeTabId: nextActive,
          closedTabs: pushClosed(closedTabs, removed),
        });
      },

      closeTabsToTheRight: (id) => {
        const { tabs, activeTabId, closedTabs } = get();
        const idx = tabs.findIndex((t) => t.id === id);
        if (idx < 0) return;
        const removed = tabs.filter((t, i) => i > idx && t.closable);
        const nextTabs = tabs.filter((t, i) => i <= idx || !t.closable);
        if (nextTabs.length === tabs.length) return;
        const nextActive = nextTabs.some((t) => t.id === activeTabId)
          ? activeTabId
          : id;
        set({
          tabs: nextTabs,
          activeTabId: nextActive,
          closedTabs: pushClosed(closedTabs, removed),
        });
      },

      reopenClosedTab: () => {
        const { closedTabs } = get();
        const prev = closedTabs[closedTabs.length - 1];
        if (!prev) return undefined;
        const rest = closedTabs.slice(0, -1);
        if (prev.kind === "home" || !prev.url) {
          const home = makeHomeTab();
          set((s) => ({
            tabs: [...s.tabs, home],
            activeTabId: home.id,
            closedTabs: rest,
          }));
          return home.id;
        }
        // 新 id：旧的原生 webview 可能还在异步销毁中
        const tab: BrowserTab = {
          ...prev,
          id: newId("browser"),
          audioPlaying: false,
          faviconUrl: prev.faviconUrl ?? faviconForUrl(prev.url),
        };
        set((s) => ({
          tabs: [...s.tabs, tab],
          activeTabId: tab.id,
          closedTabs: rest,
        }));
        return tab.id;
      },

      duplicateTab: (id) => {
        const tab = get().tabs.find((t) => t.id === id);
        if (!tab) return undefined;
        if (tab.kind === "home") return get().openHomeTab();
        if (!tab.url) return undefined;
        // 故意再开一页，不走 openWebviewTab 短时去重
        const next: BrowserTab = {
          id: newId("browser"),
          kind: "webview",
          title: tab.title,
          closable: true,
          url: tab.url,
          faviconUrl: tab.faviconUrl ?? faviconForUrl(tab.url),
        };
        set((s) => ({
          tabs: [...s.tabs, next],
          activeTabId: next.id,
        }));
        return next.id;
      },

      moveTabTo: (draggedId, targetId) => {
        if (draggedId === targetId) return;
        set((s) => {
          const from = s.tabs.findIndex((t) => t.id === draggedId);
          const to = s.tabs.findIndex((t) => t.id === targetId);
          if (from < 0 || to < 0 || from === to) return s;
          const next = [...s.tabs];
          const [moved] = next.splice(from, 1);
          next.splice(to, 0, moved!);
          return { tabs: next };
        });
      },

      setActive: (id) => {
        if (!get().tabs.some((t) => t.id === id)) return;
        set({ activeTabId: id });
      },

      updateUrl: (id, url) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === id
              ? {
                  ...t,
                  url,
                  faviconUrl: faviconForUrl(url) ?? t.faviconUrl,
                  title: t.title === "新标签页" || t.title === translate("新标签页") || !t.title ? titleFromUrl(url) : t.title,
                }
              : t,
          ),
        }));
      },

      updateTitle: (id, title) => {
        const clean = title.trim();
        if (!clean) return;
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === id ? { ...t, title: clean } : t)),
        }));
      },

      updateAudio: (id, audio) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === id
              ? { ...t, audioPlaying: audio.playing, audioMuted: audio.muted }
              : t,
          ),
        }));
      },

      setMuted: (id, muted) => {
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === id ? { ...t, audioMuted: muted } : t)),
        }));
      },

      setZoom: (id, zoom) => {
        const clamped = Math.min(3, Math.max(0.5, zoom));
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === id ? { ...t, zoom: clamped } : t)),
        }));
      },

      setTabLoading: (id, loading) => {
        set((s) => {
          if ((s.tabLoading[id] ?? false) === loading) return s;
          return { tabLoading: { ...s.tabLoading, [id]: loading } };
        });
      },

      setTabError: (id, error) => {
        set((s) => {
          if (error == null) {
            if (!(id in s.tabError)) return s;
            const next = { ...s.tabError };
            delete next[id];
            return { tabError: next };
          }
          if (s.tabError[id] === error) return s;
          return { tabError: { ...s.tabError, [id]: error } };
        });
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ tabs: s.tabs, activeTabId: s.activeTabId }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        if (!state.tabs.length) {
          const home = makeHomeTab();
          state.tabs = [home];
          state.activeTabId = home.id;
          return;
        }
        // 旧持久化数据里的 google favicon 地址在国内加载失败，重算为可用源
        for (const tab of state.tabs) {
          if (tab.faviconUrl?.includes("google.com/s2/favicons") && tab.url) {
            tab.faviconUrl = faviconForUrl(tab.url);
          }
        }
        if (!state.tabs.some((t) => t.id === state.activeTabId)) {
          state.activeTabId = state.tabs[0]!.id;
        }
      },
    },
  ),
);

/** 确保 hydrate 后有 activeTabId */
export function ensureBrowserActiveTab() {
  const s = useBrowserTabStore.getState();
  if (!s.activeTabId && s.tabs[0]) {
    useBrowserTabStore.setState({ activeTabId: s.tabs[0].id });
  }
}
