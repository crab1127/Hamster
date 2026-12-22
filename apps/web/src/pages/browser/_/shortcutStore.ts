import { translate } from "@/i18n";
/** 新标签页「快速访问」快捷站点。 */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { isUrlLike, normalizeWebUrl } from "./history/address";

export interface SiteShortcut {
  id: string;
  title: string;
  url: string;
  faviconUrl?: string;
  order: number;
}

interface ShortcutStore {
  items: SiteShortcut[];
  add: (input: { title: string; url: string }) => SiteShortcut | null;
  remove: (id: string) => void;
  sortedItems: () => SiteShortcut[];
  findByUrl: (url: string) => SiteShortcut | undefined;
}

const STORAGE_KEY = "hdm-assets:browser-shortcuts";

const DEFAULTS: SiteShortcut[] = [
  {
    id: "sc-huaban",
    title: translate("花瓣网"),
    url: "https://huaban.com/",
    faviconUrl: "https://favicon.im/huaban.com",
    order: 0,
  },
  {
    id: "sc-zcool",
    title: translate("站酷 ZCOOL"),
    url: "https://www.zcool.com.cn/",
    faviconUrl: "https://favicon.im/www.zcool.com.cn",
    order: 1,
  },
];

function newId() {
  return `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeShortcutUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || !isUrlLike(trimmed)) return null;
  try {
    const full = normalizeWebUrl(trimmed);
    const u = new URL(full);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.endsWith("/") && u.pathname !== "/") {
      u.pathname = u.pathname.replace(/\/+$/, "");
    }
    return u.toString();
  } catch {
    return null;
  }
}

function titleFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 32);
  }
}

/** 站点图标源：favicon.im 国内可直连（google s2 不可达） */
function faviconForUrl(url: string): string {
  try {
    const host = new URL(url).hostname;
    return `https://favicon.im/${host}`;
  } catch {
    return "";
  }
}

export function canBookmarkAddress(address: string): boolean {
  return normalizeShortcutUrl(address) != null;
}

export const useShortcutStore = create<ShortcutStore>()(
  persist(
    (set, get) => ({
      items: DEFAULTS.map((d) => ({ ...d })),

      sortedItems: () =>
        [...get().items].sort((a, b) => a.order - b.order),

      findByUrl: (url) => {
        const norm = normalizeShortcutUrl(url);
        if (!norm) return undefined;
        return get().items.find((i) => i.url === norm);
      },

      add: ({ title, url }) => {
        const norm = normalizeShortcutUrl(url);
        if (!norm) return null;
        const existing = get().items.find((i) => i.url === norm);
        const cleanTitle = title.trim() || titleFromUrl(norm);
        if (existing) {
          const updated = {
            ...existing,
            title: cleanTitle,
            faviconUrl: faviconForUrl(norm),
          };
          set((s) => ({
            items: s.items.map((i) => (i.id === existing.id ? updated : i)),
          }));
          return updated;
        }
        const item: SiteShortcut = {
          id: newId(),
          title: cleanTitle,
          url: norm,
          faviconUrl: faviconForUrl(norm),
          order: get().items.length,
        };
        set((s) => ({ items: [...s.items, item] }));
        return item;
      },

      remove: (id) => {
        set((s) => ({
          items: s.items
            .filter((i) => i.id !== id)
            .map((item, order) => ({ ...item, order })),
        }));
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ items: s.items }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        state.items = state.items.map((item) =>
          item.faviconUrl?.includes("google.com/s2/favicons")
            ? { ...item, faviconUrl: faviconForUrl(item.url) }
            : item,
        );
      },
    },
  ),
);
