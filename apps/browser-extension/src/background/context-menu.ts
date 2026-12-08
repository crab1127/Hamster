import { fileNameOf, kindFromUrl } from "@/shared/media";
import type { RecentItem } from "@/shared/messages";
import { createCollect, importUrl } from "./api";
import { pushRecent, recentKey } from "./recent";

/**
 * 右键「收藏到 MediaForge」（迭代 20 批次 5 / D-071）。
 *
 * 入口分工（与侧栏一致，只是省掉打开面板这一步）：
 * - 图片 → `POST /api/import/url`（单张，同步）
 * - 视频 / 音频 / 页面 → `POST /api/collect/tasks`（整页交给 yt-dlp）
 *
 * 视频元素的 `srcUrl` 常常是 `blob:`（播放器自己拼的流），所以视频右键一律用
 * **页面地址**建采集任务，而不是那个没用的 blob 地址（迭代 20 §2）。
 */

/** 菜单 id 全部带前缀，避免和别的扩展撞。 */
const MENU = {
  image: "mediaforge:save-image",
  link: "mediaforge:save-link",
  media: "mediaforge:collect-media",
  page: "mediaforge:collect-page",
} as const;

/** chrome 类型把 contexts 定为「至少一个」的元组，这里起个别名免得每行都写一遍。 */
type MenuContexts = [
  `${chrome.contextMenus.ContextType}`,
  ...`${chrome.contextMenus.ContextType}`[],
];

/** 记录已注册的菜单，供诊断 / 验收读取（MV3 没有「列出菜单」的 API）。 */
const MENUS_KEY = "mediaforge.contextMenus";

const BADGE_OK = "#16a34a";
const BADGE_FAIL = "#dc2626";

/** 在 toolbar 图标上打一个计数徽标：右键收藏是「无界面」操作，得给用户一点回音。 */
async function bumpBadge(failed: boolean): Promise<void> {
  try {
    const current = await chrome.action.getBadgeText({});
    const count = (Number.parseInt(current, 10) || 0) + 1;
    await chrome.action.setBadgeText({ text: String(count) });
    await chrome.action.setBadgeBackgroundColor({ color: failed ? BADGE_FAIL : BADGE_OK });
  } catch {
    // badge 不可用不影响入库。
  }
}

function item(
  kind: RecentItem["kind"],
  url: string,
  status: RecentItem["status"],
  detail: string,
): RecentItem {
  return {
    key: recentKey(url, kind),
    kind,
    label: fileNameOf(url),
    url,
    status,
    detail,
    at: Date.now(),
  };
}

async function saveImage(url: string, referer?: string): Promise<void> {
  const reply = await importUrl({ url, referer, file_name: fileNameOf(url) });
  if (reply.ok) {
    await pushRecent(
      item("image", url, reply.data.deduped ? "deduped" : "done", reply.data.asset_id),
    );
    await bumpBadge(false);
  } else {
    await pushRecent(item("image", url, "error", `${reply.code}: ${reply.message}`));
    await bumpBadge(true);
  }
}

async function collectPage(url: string, kind: RecentItem["kind"], title?: string): Promise<void> {
  const reply = await createCollect({ url, title });
  if (reply.ok) {
    await pushRecent(item(kind, url, "collecting", reply.data.id));
    await bumpBadge(false);
  } else {
    await pushRecent(item(kind, url, "error", `${reply.code}: ${reply.message}`));
    await bumpBadge(true);
  }
}

/**
 * 右键点击的实际动作。抽成导出函数，方便验收脚本通过消息直接驱动同一条链路。
 */
export async function performContextAction(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): Promise<void> {
  const referer = info.pageUrl ?? tab?.url;
  const url = info.srcUrl ?? info.linkUrl ?? info.pageUrl ?? tab?.url ?? "";
  if (!url) {
    return;
  }

  switch (info.menuItemId) {
    case MENU.image:
      await saveImage(url, referer);
      return;
    case MENU.link: {
      // 链接指向图片就按单张导入，否则当整页采集（yt-dlp 能解析大多数站点页）。
      const kind = kindFromUrl(url);
      if (kind === "image") {
        await saveImage(url, referer);
      } else {
        await collectPage(url, "page", tab?.title);
      }
      return;
    }
    case MENU.media:
    case MENU.page:
    default:
      await collectPage(referer || url, "page", tab?.title);
      return;
  }
}

/** `onInstalled` 时注册；先 removeAll 保证更新扩展后不会残留旧菜单。 */
export function registerContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    const entries: { id: string; title: string; contexts: MenuContexts }[] = [
      { id: MENU.image, title: "收藏图片到 MediaForge", contexts: ["image"] },
      { id: MENU.link, title: "收藏链接到 MediaForge", contexts: ["link"] },
      { id: MENU.media, title: "采集本页音视频到 MediaForge", contexts: ["video", "audio"] },
      { id: MENU.page, title: "采集本页到 MediaForge", contexts: ["page"] },
    ];
    for (const entry of entries) {
      chrome.contextMenus.create({ id: entry.id, title: entry.title, contexts: entry.contexts });
    }
    // 记一份清单：headless 里没法弹出原生菜单，但可以断言菜单确实注册过。
    void chrome.storage.local.set({
      [MENUS_KEY]: entries.map((entry) => ({ id: entry.id, contexts: entry.contexts })),
    });
  });
}

export function onContextClicked(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): void {
  void performContextAction(info, tab);
}

/** 侧栏打开时清掉累计的徽标计数（后台的 `recent` 分支调它，D-075）。 */
export async function clearBadge(): Promise<void> {
  try {
    await chrome.action.setBadgeText({ text: "" });
  } catch {
    // 同上。
  }
}
