/** 素材模块共用搜索/筛选状态：布局顶栏全局搜索写入，浏览页消费；标签页搜索会跳到全部素材。 */

import { create } from "zustand";
import type { SortField, SortOrder } from "@/api/types";
import {
  defaultUrlState,
  EMPTY_FILTER,
  type LibraryFilter,
  type LibraryUrlState,
  type LibraryViewMode,
} from "./filters";

interface AssetsSearchState extends LibraryUrlState {
  updateFilter: (patch: Partial<LibraryFilter>) => void;
  setFilter: (filter: LibraryFilter) => void;
  resetFilter: () => void;
  setSort: (sort: SortField, order: SortOrder) => void;
  setView: (view: LibraryViewMode) => void;
  /** 应用预设：覆盖 filter + sort。 */
  applyPreset: (input: {
    filter: LibraryFilter;
    sort: SortField;
    order: SortOrder;
  }) => void;
  /** 浏览器前进/后退或深链：整包替换 filter + sort + view。 */
  replaceFromUrl: (state: LibraryUrlState) => void;
  /** 切库时回到默认偏好与空筛选：单例 store 不能把上一个库的条件带过去。 */
  resetForLibrary: () => void;
  /** 当前 store → 可写进 URL 的快照。 */
  toUrlState: () => LibraryUrlState;
}

// 模块级 store 只创建一次：初值取设置页持久化的偏好（localStorage 镜像），
// 之后在设置页改偏好会显式调用 setView/setSort 同步，避免 keepAlive 下旧值残留。
const initialDefaults = defaultUrlState();

export const useAssetsSearchStore = create<AssetsSearchState>()((set, get) => ({
  filter: { ...EMPTY_FILTER },
  sort: initialDefaults.sort,
  order: initialDefaults.order,
  view: initialDefaults.view,

  updateFilter: (patch) =>
    set((state) => ({
      filter: { ...state.filter, ...patch },
    })),

  setFilter: (filter) => set({ filter: { ...EMPTY_FILTER, ...filter } }),

  resetFilter: () => set({ filter: { ...EMPTY_FILTER } }),

  setSort: (sort, order) => set({ sort, order }),

  setView: (view) => set({ view }),

  applyPreset: ({ filter, sort, order }) =>
    set({
      filter: { ...EMPTY_FILTER, ...filter },
      sort,
      order,
    }),

  replaceFromUrl: (state) =>
    set({
      filter: { ...EMPTY_FILTER, ...state.filter },
      sort: state.sort,
      order: state.order,
      view: state.view,
    }),

  resetForLibrary: () => {
    const defaults = defaultUrlState();
    set({
      filter: { ...EMPTY_FILTER },
      sort: defaults.sort,
      order: defaults.order,
      view: defaults.view,
    });
  },

  toUrlState: () => {
    const { filter, sort, order, view } = get();
    return { filter, sort, order, view };
  },
}));
