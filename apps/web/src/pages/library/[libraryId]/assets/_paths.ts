import { useMemo } from "react";
import { useParams } from "react-router-dom";
import { useLibraryStore } from "@/store/libraryStore";

/**
 * 素材模块路由（迭代 43 / D-094）：库进了 URL，所有路径都带 `/{libraryId}` 前缀，
 * 所以这里不再导出常量，而是按库生成一套路径。
 *
 * 用法：`const paths = useAssetsPaths()`，然后 `to={paths.tags}` / `paths.folder(id)`。
 * 之所以不做成「相对路径 + 包装 Link」，是因为素材模块内有大量
 * `location.pathname.startsWith(...)` 的选中态判断，拿绝对路径最直观。
 */
export interface AssetsPaths {
  /** `/library/:id/assets` */
  root: string;
  /** 无标签、无虚拟文件夹、不在真实文件夹下的素材。 */
  unclassified: string;
  /** 标签整页管理。 */
  tags: string;
  /** 回收站。 */
  trash: string;
  /** 未选中具体文件夹时的引导页。 */
  folders: string;
  /** 画布。 */
  board: (id: string) => string;
  /** 物理文件夹；`sub` 为相对子路径。 */
  folder: (id: string, sub?: string) => string;
  /** 虚拟文件夹；与物理夹用 `/folders/v/:id` 区分。 */
  virtualFolder: (id: string) => string;
}

export function assetsPaths(libraryId: string): AssetsPaths {
  const root = `/library/${encodeURIComponent(libraryId)}/assets`;
  return {
    root,
    unclassified: `${root}/unclassified`,
    tags: `${root}/tags`,
    trash: `${root}/trash`,
    folders: `${root}/folders`,
    board: (id) => `${root}/boards/${encodeURIComponent(id)}`,
    folder: (id, sub) => {
      const base = `${root}/folders/${encodeURIComponent(id)}`;
      return sub ? `${base}?${new URLSearchParams({ sub }).toString()}` : base;
    },
    virtualFolder: (id) => `${root}/folders/v/${encodeURIComponent(id)}`,
  };
}

/**
 * 路由里的库 id。素材页一定挂在 `/library/:libraryId` 下，
 * 回退 store 只是兜底（例如开发时热重载把 params 短暂清空）。
 */
export function useRouteLibraryId(): string {
  const params = useParams<{ libraryId?: string }>();
  const stored = useLibraryStore((state) => state.id);
  return params.libraryId ?? stored ?? "";
}

export function useAssetsPaths(): AssetsPaths {
  const libraryId = useRouteLibraryId();
  return useMemo(() => assetsPaths(libraryId), [libraryId]);
}

/** 展示用：取路径最后一段。 */
export function folderDisplayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
