import { translate } from "@/i18n";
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
    name: translate("百度"),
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

/** 设置页表单的可编辑字段；id / builtin 由 store 决定。 */
export interface EngineDraft {
  name: string;
  keyword: string;
  urlTemplate: string;
}

/** 返回错误文案；返回 null 表示校验通过。 */
export function validateEngineDraft(
  draft: EngineDraft,
  engines: SearchEngine[],
  excludeId?: string,
): string | null {
  const name = draft.name.trim();
  if (!name) return translate("名称不能为空");
  const keyword = normalizeKeyword(draft.keyword);
  if (!/^[a-z0-9]{1,16}$/.test(keyword)) {
    return translate("快捷关键字只能是 1–16 位字母或数字");
  }
  const conflict = engines.find(
    (engine) => engine.id !== excludeId && normalizeKeyword(engine.keyword) === keyword,
  );
  if (conflict) return translate("关键字「{{p0}}」已被 {{p1}} 占用", { p0: keyword, p1: conflict.name });
  const template = draft.urlTemplate.trim();
  if (!template.includes("%s")) return translate("地址模板必须包含 %s（查询词占位符）");
  try {
    const parsed = new URL(template.replace(/%s/g, "query"));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return translate("地址必须是 http(s) 链接");
    }
  } catch {
    return translate("地址模板不是合法 URL");
  }
  return null;
}

interface SearchEngineState {
  engines: SearchEngine[];
  defaultId: string;
  setDefault: (id: string) => void;
  cycleDefault: () => void;
  /** 返回错误文案；null 表示成功。 */
  add: (draft: EngineDraft) => string | null;
  update: (id: string, draft: EngineDraft) => string | null;
  /** 内置引擎不可删（保证列表永不为空，地址栏解析始终有兜底）。 */
  remove: (id: string) => string | null;
  reset: () => void;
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

      add: (draft) => {
        const error = validateEngineDraft(draft, get().engines);
        if (error) return error;
        const engine: SearchEngine = {
          id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          name: draft.name.trim(),
          keyword: normalizeKeyword(draft.keyword),
          urlTemplate: draft.urlTemplate.trim(),
          builtin: false,
        };
        set((state) => ({ engines: [...state.engines, engine] }));
        return null;
      },

      update: (id, draft) => {
        if (!get().engines.some((engine) => engine.id === id)) return translate("引擎不存在");
        const error = validateEngineDraft(draft, get().engines, id);
        if (error) return error;
        set((state) => ({
          engines: state.engines.map((engine) =>
            engine.id === id
              ? {
                  ...engine,
                  name: draft.name.trim(),
                  keyword: normalizeKeyword(draft.keyword),
                  urlTemplate: draft.urlTemplate.trim(),
                }
              : engine,
          ),
        }));
        return null;
      },

      remove: (id) => {
        const target = get().engines.find((engine) => engine.id === id);
        if (!target) return translate("引擎不存在");
        if (target.builtin) return translate("内置引擎不能删除，可以修改它的地址或关键字");
        set((state) => ({
          engines: state.engines.filter((engine) => engine.id !== id),
          // 删掉当前默认时回落到 Bing，避免 defaultId 指向不存在的引擎。
          defaultId:
            state.defaultId === id ? BUILTIN_SEARCH_ENGINES[0]!.id : state.defaultId,
        }));
        return null;
      },

      reset: () =>
        set({
          engines: BUILTIN_SEARCH_ENGINES.map((engine) => ({ ...engine })),
          defaultId: DEFAULT_ID,
        }),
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
