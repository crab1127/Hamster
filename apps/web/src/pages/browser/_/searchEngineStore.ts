/** 搜索引擎列表与默认引擎（地址栏 / 新标签页）。 */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export interface SearchEngine {
  id: string;
  name: string;
  keyword: string;
  urlTemplate: string;
  builtin: boolean;
}

export const BUILTIN_SEARCH_ENGINES: SearchEngine[] = [
  {
    id: "bing",
    name: "Bing",
    keyword: "b",
    urlTemplate: "https://www.bing.com/search?q=%s",
    builtin: true,
  },
  {
    id: "baidu",
    name: "百度",
    keyword: "bd",
    urlTemplate: "https://www.baidu.com/s?wd=%s",
    builtin: true,
  },
  {
    id: "google",
    name: "Google",
    keyword: "g",
    urlTemplate: "https://www.google.com/search?q=%s",
    builtin: true,
  },
  {
    id: "duckduckgo",
    name: "DuckDuckGo",
    keyword: "ddg",
    urlTemplate: "https://duckduckgo.com/?q=%s",
    builtin: true,
  },
];

const STORAGE_KEY = "hdm-assets:search-engines";
const DEFAULT_ID = "bing";

interface SearchEngineState {
  engines: SearchEngine[];
  defaultId: string;
  setDefault: (id: string) => void;
  cycleDefault: () => void;
}

function normalizeKeyword(kw: string): string {
  return kw.trim().toLowerCase();
}

function hostKey(hostname: string): string {
  return hostname.replace(/^www\./i, "").toLowerCase();
}

export function buildSearchUrl(engine: SearchEngine, query: string): string {
  return engine.urlTemplate.replace(/%s/g, encodeURIComponent(query.trim()));
}

export function keywordFromSearchUrl(
  url: string,
  engines: SearchEngine[],
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const pageHost = hostKey(parsed.hostname);
  for (const eng of engines) {
    try {
      const marker = "__HDM_Q__";
      const tpl = new URL(eng.urlTemplate.replace(/%s/g, marker));
      if (hostKey(tpl.hostname) !== pageHost) continue;
      for (const [key, val] of tpl.searchParams) {
        if (val !== marker) continue;
        const got = parsed.searchParams.get(key);
        if (got?.trim()) return got.trim();
      }
    } catch {
      // skip
    }
  }
  return null;
}

export function resolveSearchQuery(
  input: string,
  engines: SearchEngine[],
  defaultId: string,
): { url: string; engine: SearchEngine } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const defaultEngine =
    engines.find((e) => e.id === defaultId) ?? engines[0] ?? null;
  if (!defaultEngine) return null;

  const sp = trimmed.indexOf(" ");
  if (sp > 0) {
    const kw = normalizeKeyword(trimmed.slice(0, sp));
    const rest = trimmed.slice(sp + 1).trim();
    if (kw && rest) {
      const hit = engines.find((e) => normalizeKeyword(e.keyword) === kw);
      if (hit) return { url: buildSearchUrl(hit, rest), engine: hit };
    }
  }
  return { url: buildSearchUrl(defaultEngine, trimmed), engine: defaultEngine };
}

export const useSearchEngineStore = create<SearchEngineState>()(
  persist(
    (set, get) => ({
      engines: BUILTIN_SEARCH_ENGINES.map((e) => ({ ...e })),
      defaultId: DEFAULT_ID,

      setDefault: (id) => {
        if (!get().engines.some((e) => e.id === id)) return;
        set({ defaultId: id });
      },

      cycleDefault: () => {
        const { engines, defaultId } = get();
        if (!engines.length) return;
        const idx = engines.findIndex((e) => e.id === defaultId);
        const next = engines[(idx + 1) % engines.length]!;
        set({ defaultId: next.id });
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ engines: s.engines, defaultId: s.defaultId }),
    },
  ),
);

export function getDefaultSearchEngine(): SearchEngine {
  const { engines, defaultId } = useSearchEngineStore.getState();
  return engines.find((e) => e.id === defaultId) ?? engines[0]!;
}

export function resolveNonUrlToSearch(input: string): string {
  const { engines, defaultId } = useSearchEngineStore.getState();
  return (
    resolveSearchQuery(input, engines, defaultId)?.url ??
    buildSearchUrl(BUILTIN_SEARCH_ENGINES[0]!, input)
  );
}
