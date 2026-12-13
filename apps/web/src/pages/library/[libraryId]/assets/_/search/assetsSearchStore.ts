/** 素材模块共用搜索/筛选状态：布局顶栏全局搜索写入，浏览页消费；标签页搜索会跳到全部素材。 */

import { create } from "zustand";
import type { SortField, SortOrder } from "@/api/types";
import {
  DEFAULT_SORT,
  EMPTY_FILTER,
  type LibraryFilter,
  type LibraryUrlState,
  type LibraryViewMode,
} from "./filters";
import type { KeywordField } from "./SearchBar";

interface AssetsSearchState extends LibraryUrlState {
  keywordField: KeywordField;
  updateFilter: (patch: Partial<LibraryFilter>) => void;
  setFilter: (filter: LibraryFilter) => void;
  resetFilter: () => void;
  setSort: (sort: SortField, order: SortOrder) => void;
  setView: (view: LibraryViewMode) => void;
  setKeywordField: (field: KeywordField) => void;
  /** 应用预设：覆盖 filter + sort。 */
  applyPreset: (input: {
    filter: LibraryFilter;
    sort: SortField;
    order: SortOrder;
  }) => void;
  /** 浏览器前进/后退或深链：整包替换（不含 keywordField）。 */
  replaceFromUrl: (state: LibraryUrlState) => void;
  /** 当前 store → 可写进 URL 的快照。 */
  toUrlState: () => LibraryUrlState;
}

export const useAssetsSearchStore = create<AssetsSearchState>()((set, get) => ({
  filter: { ...EMPTY_FILTER },
  sort: DEFAULT_SORT.sort,
  order: DEFAULT_SORT.order,
  view: "grid",
  keywordField: "all",

  updateFilter: (patch) =>
    set((state) => ({
      filter: { ...state.filter, ...patch },
    })),

  setFilter: (filter) => set({ filter: { ...EMPTY_FILTER, ...filter } }),

  resetFilter: () => set({ filter: { ...EMPTY_FILTER } }),

  setSort: (sort, order) => set({ sort, order }),

  setView: (view) => set({ view }),

  setKeywordField: (keywordField) => set({ keywordField }),

  applyPreset: ({ filter, sort, order }) =>
    set({
      filter: { ...EMPTY_FILTER, ...filter },
      sort,
      order,
      keywordField: filter.semantic ? get().keywordField : "all",
    }),

  replaceFromUrl: (state) =>
    set({
      filter: { ...EMPTY_FILTER, ...state.filter },
      sort: state.sort,
      order: state.order,
      view: state.view,
    }),

  toUrlState: () => {
    const { filter, sort, order, view } = get();
    return { filter, sort, order, view };
  },
}));
