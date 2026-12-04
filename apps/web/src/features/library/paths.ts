/** 素材库路由常量：侧栏、页面、跳转都从这里取，避免两边各写一份字符串。 */

export const LIBRARY_ALL_PATH = "/index";
export const LIBRARY_UNUSED_PATH = "/unused";
export const LIBRARY_USED_PATH = "/used";
export const LIBRARY_DUPLICATES_PATH = "/duplicates";
export const LIBRARY_WATCH_ROOTS_PATH = "/watch-roots";

export const collectionPath = (id: string) => `/collections/${encodeURIComponent(id)}`;
