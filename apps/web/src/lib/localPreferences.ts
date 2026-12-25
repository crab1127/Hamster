/**
 * 需要"同步可读"的设置镜像。
 *
 * 设置本身以服务端 `app_settings` 为准（见 `pages/settings/defaults.ts`），
 * 但素材页的 URL 解析是纯函数：深链 / 前进后退时必须在同一帧拿到默认视图与排序，
 * 不能等 React Query 异步取回。所以这几个 key 保存时额外写一份到 localStorage。
 *
 * 视图/排序/图标大小由素材页直接写入这里的镜像；服务端设置仍是默认视图与排序的权威注册表，
 * 这里的旧值仅作为离线 / 首屏回退。
 */

export type LocalPreferenceKey =
  | "ui.assets_default_view"
  | "ui.assets_default_sort"
  | "ui.assets_icon_size"
  | "scan.default_mode"
  | "scan.mirror_folders";

const STORAGE_KEYS: Record<LocalPreferenceKey, string> = {
  "ui.assets_default_view": "hdm.assets_default_view",
  "ui.assets_default_sort": "hdm.assets_default_sort",
  "ui.assets_icon_size": "hdm.assets_icon_size",
  "scan.default_mode": "hdm.scan_default_mode",
  "scan.mirror_folders": "hdm.scan_mirror_folders",
};

export function readLocalPreference(key: LocalPreferenceKey): string | undefined {
  try {
    return localStorage.getItem(STORAGE_KEYS[key]) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeLocalPreference(key: LocalPreferenceKey, value: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS[key], value);
  } catch {
    // 隐私模式存不下：本次会话仍生效（React state 已更新），下次会话回退默认值。
  }
}
