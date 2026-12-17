/** 采集模块路由与左侧菜单元数据（单一事实源）。 */

import { translate } from "@/i18n";

export const COLLECT_PATH = "/collect";
export const COLLECT_PLAYLISTS_PATH = "/collect/playlists";
export const COLLECT_LIVE_PATH = "/collect/live";

export type CollectSectionId = "collect" | "playlists" | "live";

export interface CollectSection {
  id: CollectSectionId;
  path: string;
  label: string;
}

/**
 * 左栏菜单：采集（默认页） / 播放列表订阅 / 直播间列表。
 *
 * 每项对应一个子路由，切换菜单即切换路由；新增项 = 这里加一行 +
 * 目录下加同名页面 + 在 `_layout.tsx` 的 `SECTION_ICONS` 补图标。
 */
export const COLLECT_SECTIONS: CollectSection[] = [
  { id: "collect", path: COLLECT_PATH, label: translate("采集") },
  { id: "playlists", path: COLLECT_PLAYLISTS_PATH, label: translate("播放列表订阅") },
  { id: "live", path: COLLECT_LIVE_PATH, label: translate("直播间列表") },
];
