/** 素材库「快捷组合搜索」预设：按库本地持久化。 */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  defaultUrlState,
  DEFAULT_SEMANTIC_ENGINE,
  EMPTY_FILTER,
  type LibraryFilter,
} from "./filters";
import type { SortField, SortOrder } from "@/api/types";

export interface SearchPreset {
  id: string;
  name: string;
  filter: LibraryFilter;
  sort: SortField;
  order: SortOrder;
  createdAt: string;
}

interface SearchPresetStore {
  /** libraryId → 预设列表 */
  byLibrary: Record<string, SearchPreset[]>;
  list: (libraryId: string) => SearchPreset[];
  save: (
    libraryId: string,
    input: {
      name: string;
      filter: LibraryFilter;
      sort: SortField;
      order: SortOrder;
    },
  ) => SearchPreset | null;
  rename: (libraryId: string, id: string, name: string) => void;
  remove: (libraryId: string, id: string) => void;
}

const STORAGE_KEY = "hdm-assets:search-presets";

function newId() {
  return `sp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 归一化旧数据：缺字段时补默认，避免读到半残预设。 */
function normalizePreset(raw: Partial<SearchPreset> | null | undefined): SearchPreset | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.name !== "string") {
    return null;
  }
  return {
    id: raw.id,
    name: raw.name.trim() || "未命名预设",
    filter: { ...EMPTY_FILTER, ...(raw.filter ?? {}) },
    sort: raw.sort ?? defaultUrlState().sort,
    order: raw.order === "asc" ? "asc" : "desc",
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
  };
}

export function isPresetWorthy(filter: LibraryFilter): boolean {
  return (
    filter.query.trim() !== "" ||
    filter.semantic ||
    filter.similarTo.trim() !== "" ||
    filter.kinds.length > 0 ||
    filter.minWidth.trim() !== "" ||
    filter.maxWidth.trim() !== "" ||
    filter.minDuration.trim() !== "" ||
    filter.maxDuration.trim() !== "" ||
    filter.minSize.trim() !== "" ||
    filter.maxSize.trim() !== "" ||
    filter.usageStatus !== "" ||
    filter.platformSource.trim() !== "" ||
    filter.tags.length > 0 ||
    filter.color !== ""
  );
}

export const useSearchPresetStore = create<SearchPresetStore>()(
  persist(
    (set, get) => ({
      byLibrary: {},

      list: (libraryId) => {
        if (!libraryId) return [];
        return get().byLibrary[libraryId] ?? [];
      },

      save: (libraryId, input) => {
        if (!libraryId) return null;
        const name = input.name.trim();
        if (!name) return null;
        const preset: SearchPreset = {
          id: newId(),
          name,
          filter: {
            ...EMPTY_FILTER,
            ...input.filter,
            engine: input.filter.engine || DEFAULT_SEMANTIC_ENGINE,
          },
          sort: input.sort,
          order: input.order,
          createdAt: new Date().toISOString(),
        };
        set((state) => ({
          byLibrary: {
            ...state.byLibrary,
            [libraryId]: [...(state.byLibrary[libraryId] ?? []), preset],
          },
        }));
        return preset;
      },

      rename: (libraryId, id, name) => {
        const next = name.trim();
        if (!libraryId || !next) return;
        set((state) => ({
          byLibrary: {
            ...state.byLibrary,
            [libraryId]: (state.byLibrary[libraryId] ?? []).map((item) =>
              item.id === id ? { ...item, name: next } : item,
            ),
          },
        }));
      },

      remove: (libraryId, id) => {
        if (!libraryId) return;
        set((state) => ({
          byLibrary: {
            ...state.byLibrary,
            [libraryId]: (state.byLibrary[libraryId] ?? []).filter((item) => item.id !== id),
          },
        }));
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ byLibrary: state.byLibrary }),
      merge: (persisted, current) => {
        const raw = (persisted as { byLibrary?: Record<string, unknown> } | undefined)?.byLibrary;
        if (!raw || typeof raw !== "object") {
          return current;
        }
        const byLibrary: Record<string, SearchPreset[]> = {};
        for (const [libraryId, list] of Object.entries(raw)) {
          if (!Array.isArray(list)) continue;
          byLibrary[libraryId] = list
            .map((item) => normalizePreset(item as Partial<SearchPreset>))
            .filter((item): item is SearchPreset => item !== null);
        }
        return { ...current, byLibrary };
      },
    },
  ),
);
