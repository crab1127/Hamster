/** 素材库路由常量：侧栏、页面、跳转都从这里取，避免两边各写一份字符串。 */

export const LIBRARY_ALL_PATH = "/library/index";
export const LIBRARY_UNUSED_PATH = "/library/unused";
export const LIBRARY_USED_PATH = "/library/used";

export const collectionPath = (id: string) => `/library/collections/${encodeURIComponent(id)}`;
