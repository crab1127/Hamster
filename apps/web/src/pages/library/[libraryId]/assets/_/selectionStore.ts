import { create } from "zustand";
import type { AssetDTO } from "@/api/types";
import { readLocalPreference, writeLocalPreference } from "@/lib/localPreferences";
import type { SeekRequest } from "@assets/_/AssetPlayer";

/** 图标视图滑块范围（缩略图高度，px）。 */
export const ICON_SIZE_MIN = 64;
export const ICON_SIZE_MAX = 240;
export const ICON_SIZE_STEP = 8;
export const DEFAULT_ICON_SIZE = 112;

function clampIconSize(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_ICON_SIZE;
  }
  const stepped =
    Math.round((value - ICON_SIZE_MIN) / ICON_SIZE_STEP) * ICON_SIZE_STEP +
    ICON_SIZE_MIN;
  return Math.min(ICON_SIZE_MAX, Math.max(ICON_SIZE_MIN, stepped));
}

function initialIconSize(): number {
  const raw = readLocalPreference("ui.assets_icon_size");
  if (!raw) {
    return DEFAULT_ICON_SIZE;
  }
  return clampIconSize(Number(raw));
}

/**
 * 素材模块的「选中上下文」：右侧 Inspector 依据它决定显示什么。
 *
 * 只放 UI 选中态与图标尺寸，不放服务端数据——素材/标签/文件夹/画布列表仍由 React Query 缓存，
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
  | {
      kind: "tags";
      /** 当前选中的标签 id（多选时为全部；单选详情时长度为 1）。 */
      ids: string[];
      /** 详情聚焦的那一条；多选汇总时为 null。 */
      primary: string | null;
      /** 标签管理页当前筛选结果，供右侧「全选」使用。 */
      filteredIds?: string[];
    }
  | { kind: "trash"; asset: AssetDTO };

interface AssetsUiState {
  target: SelectionTarget;
  /** 图标视图的缩略图高度（px），由「布局 → 图标大小」滑块实时调整。 */
  iconSize: number;
  /** 字幕命中跳转请求（只在 asset 详情里消费）。 */
  seek: SeekRequest | null;
  setTarget: (target: SelectionTarget) => void;
  clearTarget: () => void;
  /** 切库时清空跨库无效的选中上下文；iconSize 是用户偏好，保留。 */
  resetForLibrary: () => void;
  setIconSize: (size: number) => void;
  setSeek: (seek: SeekRequest | null) => void;
}

export const useAssetsUiStore = create<AssetsUiState>()((set) => ({
  target: { kind: "none" },
  iconSize: initialIconSize(),
  seek: null,
  setTarget: (target) => set({ target }),
  clearTarget: () => set({ target: { kind: "none" }, seek: null }),
  resetForLibrary: () => set({ target: { kind: "none" }, seek: null }),
  setIconSize: (size) => {
    const next = clampIconSize(size);
    writeLocalPreference("ui.assets_icon_size", String(next));
    set({ iconSize: next });
  },
  setSeek: (seek) => set({ seek }),
}));
