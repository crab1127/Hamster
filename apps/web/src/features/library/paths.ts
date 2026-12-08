/** 素材库路由常量：侧栏、页面、跳转都从这里取，避免两边各写一份字符串。 */

export const LIBRARY_ALL_PATH = "/index";
export const LIBRARY_COLLECT_PATH = "/collect";
export const LIBRARY_TASKS_PATH = "/tasks";
export const LIBRARY_TRASH_PATH = "/trash";
export const LIBRARY_FOLDERS_PATH = "/folders";
export const LIBRARY_SETTINGS_PATH = "/settings";

/** 设置页内「重复文件」锚点（`/settings#duplicates`）。 */
export const LIBRARY_SETTINGS_DUPLICATES_HASH = "duplicates";
/** 设置页内「模型管理」锚点（`/settings#models`）。 */
export const LIBRARY_SETTINGS_MODELS_HASH = "models";
/** 设置页内「外部工具」锚点（`/settings#tools`）。 */
export const LIBRARY_SETTINGS_TOOLS_HASH = "tools";

/** @deprecated 迭代 09 起不再做一级导航，保留给旧书签重定向。 */
export const LIBRARY_UNUSED_PATH = "/unused";
/** @deprecated 同上 */
export const LIBRARY_USED_PATH = "/used";
/** @deprecated 重定向到设置页重复文件区 */
export const LIBRARY_DUPLICATES_PATH = "/duplicates";
/** @deprecated 重定向到文件夹壳（迭代 10 接真树） */
export const LIBRARY_WATCH_ROOTS_PATH = "/watch-roots";

export const collectionPath = (id: string) => `/collections/${encodeURIComponent(id)}`;
export const folderPath = (id: string, sub?: string) => {
  const base = `/folders/${encodeURIComponent(id)}`;
  if (!sub) {
    return base;
  }
  const params = new URLSearchParams();
  params.set("sub", sub);
  return `${base}?${params.toString()}`;
};

/** 虚拟文件夹浏览；与物理 `/folders/:id` 用 `/folders/v/:id` 区分。 */
export const virtualFolderPath = (id: string) => `/folders/v/${encodeURIComponent(id)}`;

export const settingsDuplicatesPath = () =>
  `${LIBRARY_SETTINGS_PATH}#${LIBRARY_SETTINGS_DUPLICATES_HASH}`;

/** 展示用：取路径最后一段。 */
export function folderDisplayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
