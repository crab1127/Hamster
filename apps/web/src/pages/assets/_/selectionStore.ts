import { create } from "zustand";
import type { AssetDTO } from "@/api/types";
import type { SeekRequest } from "@/pages/assets/_/AssetPlayer";

/**
 * 素材模块的「选中上下文」：右侧 Inspector 依据它决定显示什么。
 *
 * 只放 UI 选中态，不放服务端数据——素材/标签/文件夹/画布列表仍由 React Query 缓存，
 * 这里只存「当前选了谁」。Inspector 忠实反映它，所以切菜单时面板不消失、上下文不丢。
 */
export type SelectionTarget =
  | { kind: "none" }
  | {
      kind: "assets";
      /** 当前选中的素材 id（多选时为全部；单选时长度为 1）。 */
      ids: string[];
      /** 详情聚焦的那一条；多选汇总时为 null。 */
      primary: string | null;
      /** 列表当前顺序，供详情 ←/→ 切换。 */
      orderedIds: string[];
    }
  | { kind: "tag"; tagId: string }
  | { kind: "trash"; asset: AssetDTO };

interface AssetsUiState {
  target: SelectionTarget;
  inspectorOpen: boolean;
  /** 字幕命中跳转请求（只在 asset 详情里消费）。 */
  seek: SeekRequest | null;
  setTarget: (target: SelectionTarget) => void;
  clearTarget: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  setSeek: (seek: SeekRequest | null) => void;
}

/** 宽窗口默认展开，窄窗口默认收起（沿用原来 1180px 的规则）。 */
const initialInspectorOpen =
  typeof window === "undefined" ? true : window.innerWidth >= 1180;

export const useAssetsUiStore = create<AssetsUiState>()((set) => ({
  target: { kind: "none" },
  inspectorOpen: initialInspectorOpen,
  seek: null,
  setTarget: (target) => set({ target }),
  clearTarget: () => set({ target: { kind: "none" }, seek: null }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  toggleInspector: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),
  setSeek: (seek) => set({ seek }),
}));
