/** 素材模块路由：与 `pages/assets/**` 文件即路由一致。 */

export const ASSETS_PATH = "/assets";
export const ASSETS_TAGS_PATH = "/assets/tags";
export const ASSETS_TRASH_PATH = "/assets/trash";
export const ASSETS_FOLDERS_PATH = "/assets/folders";

export const collectionPath = (id: string) =>
  `${ASSETS_PATH}/collections/${encodeURIComponent(id)}`;

export const folderPath = (id: string, sub?: string) => {
  const base = `${ASSETS_FOLDERS_PATH}/${encodeURIComponent(id)}`;
  if (!sub) {
    return base;
  }
  const params = new URLSearchParams();
  params.set("sub", sub);
  return `${base}?${params.toString()}`;
};

/** 虚拟文件夹；与物理夹用 `/assets/folders/v/:id` 区分。 */
export const virtualFolderPath = (id: string) =>
  `${ASSETS_FOLDERS_PATH}/v/${encodeURIComponent(id)}`;

/** 展示用：取路径最后一段。 */
export function folderDisplayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
