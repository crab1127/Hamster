import { fileNameOf, kindFromUrl } from "@/shared/media";
import { t } from "@/i18n/core";
import { MESSAGE } from "@/shared/messages";
import type { ClipExtractReply, RecentItem } from "@/shared/messages";
import { createClip, createCollect, createLink, createText } from "./api";
import { pushRecent, recentKey } from "./recent";
import { captureFullPage, captureRegionShot, type ShotKind } from "./screenshot";
import { trackTask } from "./task-watch";

/**
 * 右键「收藏到 MediaForge」（迭代 20 批次 5 / D-071）。
 *
 * 入口分工（与侧栏一致，只是省掉打开面板这一步）：
 * - 图片 → `POST /api/collect/tasks`（`direct` 任务，异步下载入库）
 * - 视频 / 音频 → `POST /api/collect/tasks`（交给 yt-dlp）
 * - 网页 → **剪藏**（`/api/assets/clips`）：正文 markdown + 图片本地化，迭代 24
 * - 网页 → **截图**（`/api/collect/tasks` `screenshot` 任务）：整页拼接 / 区域框选，迭代 25
 *
 * 视频元素的 `srcUrl` 常常是 `blob:`（播放器自己拼的流），所以视频右键一律用
 * **页面地址**建采集任务，而不是那个没用的 blob 地址（迭代 20 §2）。
 *
 * 迭代 23 起链接与摘录也是素材，存完直接出现在素材库里，没有「收集箱」页。
 * 迭代 24 把「收藏本页」升级成剪藏：抓不到正文（首页 / 列表页 / 图片墙）时静默退回只存链接。
 */

/** 菜单 id 全部带前缀，避免和别的扩展撞。 */
const MENU = {
  image: "mediaforge:save-image",
  link: "mediaforge:save-link",
  media: "mediaforge:collect-media",
  page: "mediaforge:collect-page",
  savePage: "mediaforge:save-page-link",
  saveLink: "mediaforge:save-link-as-asset",
  saveText: "mediaforge:save-selection-text",
  shotPage: "mediaforge:shot-full-page",
  shotRegion: "mediaforge:shot-region",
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
  // 右键单张图片也走任务：建 direct 任务带 cookie / referer，和服务 worker
  // 补全原站请求头，避免防盗链图片失败；任务中心能看到进度与失败原因。
  const reply = await createCollect(
    {
      kind: "direct",
      selection: {
        url,
        referer,
        file_name: fileNameOf(url),
        file_type: "image",
      },
    },
    url,
  );
  if (reply.ok) {
    await pushRecent(item("image", url, "collecting", reply.data.id));
    await trackTask(reply.data.id, recentKey(url, "image"));
    await bumpBadge(false);
  } else {
    await pushRecent(item("image", url, "error", `${reply.code}: ${reply.message}`));
    await bumpBadge(true);
  }
}

async function collectPage(url: string, kind: RecentItem["kind"], title?: string): Promise<void> {
  const reply = await createCollect({ kind: "ytdlp", selection: { url, title } });
  if (reply.ok) {
    await pushRecent(item(kind, url, "collecting", reply.data.id));
    await trackTask(reply.data.id, recentKey(url, kind));
    await bumpBadge(false);
  } else {
    await pushRecent(item(kind, url, "error", `${reply.code}: ${reply.message}`));
    await bumpBadge(true);
  }
}

/**
 * 收藏网址（迭代 23）：只写一条 link 素材，不下载任何东西。
 *
 * 一次右键的反馈必须落到「最近入库」里——右键是「无界面」操作，没有回音用户会重复点。
 * 标题用页面标题，比 URL 末段可读；没有标题时服务端拿域名兜底。
 */
async function saveLink(url: string, title: string): Promise<void> {
  const reply = await createLink({ url, title: title.trim() || undefined });
  const entry: RecentItem = {
    ...item("page", url, "done", ""),
    label: title.trim() || fileNameOf(url),
  };

  if (!reply.ok) {
    await pushRecent({ ...entry, status: "error", detail: `${reply.code}: ${reply.message}` });
    await bumpBadge(true);
    return;
  }
  await pushRecent({
    ...entry,
    detail: reply.data.deduped ? t("recent.linkExists") : t("recent.linkSaved"),
  });
  await bumpBadge(false);
}

/** 保存选中文本：正文进素材的 `description`，同样直接出现在素材库里。 */
async function saveText(url: string, title: string, content: string): Promise<void> {
  const reply = await createText({ url, title: title.trim() || undefined, content });
  const entry: RecentItem = {
    ...item("page", url, "done", ""),
    label: content.slice(0, 40),
  };

  if (!reply.ok) {
    await pushRecent({ ...entry, status: "error", detail: `${reply.code}: ${reply.message}` });
    await bumpBadge(true);
    return;
  }
  await pushRecent({
    ...entry,
    detail: reply.data.deduped ? t("recent.textExists") : t("recent.textSaved"),
  });
  await bumpBadge(false);
}

/** 让页面的 content script 提取正文；页面没有内容脚本（比如 chrome://）时返回 null。 */
function requestClip(tabId: number): Promise<ClipExtractReply | null> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: MESSAGE.clipExtract }, (reply: unknown) => {
      // 内容脚本没注入 / 页面在加载中都会走这里，交给调用方退回「只存链接」。
      if (chrome.runtime.lastError || !reply) {
        resolve(null);
        return;
      }
      resolve(reply as ClipExtractReply);
    });
  });
}

/**
 * 网页剪藏（迭代 24）：正文提取在页面里做，服务端只负责落库与图片本地化。
 *
 * 两种失败都**静默退回「只存链接」**：提不出正文（首页 / 列表页 / 图片墙）、
 * 服务端拒收（离线 / 正文过大）。用户要的是「这一页留下来」，
 * 不该因为正文没抓到就什么都不存。
 */
async function clipPage(tab: chrome.tabs.Tab | undefined, url: string, title: string): Promise<void> {
  const fallback = () => saveLink(url, title);

  const extracted = tab?.id === undefined ? null : await requestClip(tab.id);
  if (!extracted?.ok) {
    await fallback();
    return;
  }

  const reply = await createClip(
    {
      url,
      title: extracted.result.title || title.trim() || undefined,
      markdown: extracted.result.markdown,
      images: extracted.result.images,
    },
    // 请求头挂在页面地址上（B 站等站点的图片防盗链要靠原站 Referer）。
    url,
  );

  if (!reply.ok) {
    await fallback();
    return;
  }

  const images = reply.data.images_saved;
  await pushRecent({
    ...item("page", url, reply.data.deduped ? "deduped" : "done", ""),
    label: extracted.result.title || title.trim() || fileNameOf(url),
    detail:
      images > 0
        ? t("recent.clipWithImages", { count: images })
        : reply.data.deduped
          ? t("recent.clipUpdated")
          : t("recent.clipSaved"),
  });
  await bumpBadge(false);
}

/**
 * 网页截图（迭代 25 / D-076）：整页拼接 / 区域框选，都落成普通的 `file` 素材。
 *
 * 失败时的回音尤其重要：整页截图要滚动十几屏、还会临时隐藏固定元素，
 * 用户必须知道「成了」还是「为什么没成」，否则只会以为扩展坏了。
 * 用户自己按 Esc 取消不算失败，静默返回即可。
 */
async function saveShot(
  tab: chrome.tabs.Tab | undefined,
  kind: ShotKind,
  url: string,
  title: string,
): Promise<void> {
  const label = kind === "page" ? t("recent.shotPage") : t("recent.shotRegion");
  const key = `${recentKey(url, "image")}:shot:${kind}`;
  const entry = (status: RecentItem["status"], detail: string): RecentItem => ({
    key,
    kind: "image",
    label: title.trim() ? `${label} · ${title.trim()}` : label,
    url,
    status,
    detail,
    at: Date.now(),
  });

  if (!tab?.id) {
    await pushRecent(entry("error", t("recent.noTab")));
    await bumpBadge(true);
    return;
  }

  const outcome =
    kind === "page"
      ? await captureFullPage(tab, url || tab.url, title || tab.title)
      : await captureRegionShot(tab, url || tab.url, title || tab.title);

  if (!outcome.ok) {
    if (
      outcome.error.includes(t("capture.cancelled")) ||
      outcome.error.includes(t("capture.regionTooSmall"))
    ) {
      return;
    }
    await pushRecent(entry("error", outcome.error));
    await bumpBadge(true);
    return;
  }

  const parts = [t("recent.shotQueued", { id: outcome.taskId })];
  if (outcome.frames > 1) {
    parts.push(t("recent.framesJoined", { count: outcome.frames }));
  }
  if (outcome.truncated) {
    parts.push(t("recent.pageTooLong"));
  }
  await pushRecent(entry("collecting", parts.join(" · ")));
  await trackTask(outcome.taskId, key);
  await bumpBadge(false);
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
    case MENU.savePage:
      // 剪藏：正文 + 图片；抓不到正文就退回只存链接。
      await clipPage(tab, referer || url, tab?.title ?? "");
      return;
    case MENU.saveLink:
      // 链接指向别的文章：存目标地址，标题暂时拿不到，留空让服务端用域名兜底。
      await saveLink(info.linkUrl ?? url, "");
      return;
    case MENU.shotPage:
      await saveShot(tab, "page", referer || url, tab?.title ?? "");
      return;
    case MENU.shotRegion:
      await saveShot(tab, "region", referer || url, tab?.title ?? "");
      return;
    case MENU.saveText: {
      const text = info.selectionText?.trim() ?? "";
      if (!text) {
        return;
      }
      // 同一页可以存多段；完全相同的同一段文字服务端会判重。
      await saveText(referer || url, tab?.title ?? "", text);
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
      { id: MENU.image, title: t("menu.saveImage"), contexts: ["image"] },
      // 网页上下文：剪藏是主入口（成功率高、能搜到正文），音视频下载只对特定站点有效，排后面。
      { id: MENU.savePage, title: t("menu.savePage"), contexts: ["page"] },
      // 截图放在剪藏之后：整页截图要滚十几屏、约十秒，日常更常用的是存正文。
      { id: MENU.shotPage, title: t("menu.shotPage"), contexts: ["page"] },
      { id: MENU.shotRegion, title: t("menu.shotRegion"), contexts: ["page"] },
      { id: MENU.page, title: t("menu.collectPage"), contexts: ["page"] },
      { id: MENU.saveLink, title: t("menu.saveLink"), contexts: ["link"] },
      { id: MENU.link, title: t("menu.collectLink"), contexts: ["link"] },
      { id: MENU.media, title: t("menu.collectMedia"), contexts: ["video", "audio"] },
      { id: MENU.saveText, title: t("menu.saveText"), contexts: ["selection"] },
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
