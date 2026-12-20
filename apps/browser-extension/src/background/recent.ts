import type { ApiReply, RecentItem } from "@/shared/messages";

/**
 * 「最近入库」记录（右键单张收藏的反馈，侧栏打开时消费并清角标）。
 *
 * 放 `chrome.storage.local` 而不是内存：service worker 会被回收，右键收藏完
 * 用户可能过一会儿才打开侧栏；storage 是跨 worker 生命周期唯一可靠的地方。
 */
const STORAGE_KEY = "mediaforge.recent";
const MAX_ITEMS = 20;

async function read(): Promise<RecentItem[]> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const value = stored[STORAGE_KEY];
    return Array.isArray(value) ? (value as RecentItem[]) : [];
  } catch {
    return [];
  }
}

export function listRecent(): Promise<ApiReply<RecentItem[]>> {
  return read().then(
    (data): ApiReply<RecentItem[]> => ({ ok: true, data }),
    (error): ApiReply<RecentItem[]> => ({
      ok: false,
      code: "STORAGE",
      message: error instanceof Error ? error.message : String(error),
      status: null,
    }),
  );
}

/**
 * 追加 / 更新一条记录。
 *
 * 按 `key`（通常是资源 URL）去重：同一张图反复收藏不刷屏，后一次的结果
 * （比如第一次失败、重试成功）覆盖前一次。最新的一条排在最前。
 */
export async function pushRecent(item: RecentItem): Promise<void> {
  try {
    const current = await read();
    const next = [item, ...current.filter((entry) => entry.key !== item.key)].slice(0, MAX_ITEMS);
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  } catch {
    // 存不下不影响入库本身：recent 只是反馈，不是主流程。
  }
}

export function recentKey(url: string, kind: RecentItem["kind"]): string {
  return `${kind}|${url}`;
}

/**
 * 更新已有条目的状态 / 详情（后台轮询任务终态时用）。
 *
 * 只改仍处于 `collecting` 的条目：已经被侧栏 / 其他路径回填成 done / error 的不覆盖。
 */
export async function settleRecent(
  key: string,
  status: RecentItem["status"],
  detail: string,
): Promise<void> {
  try {
    const current = await read();
    let changed = false;
    const next = current.map((entry) => {
      if (entry.key !== key || entry.status !== "collecting") {
        return entry;
      }
      changed = true;
      return { ...entry, status, detail, at: Date.now() };
    });
    if (changed) {
      await chrome.storage.local.set({ [STORAGE_KEY]: next });
    }
  } catch {
    // 反馈记录写失败不影响主流程。
  }
}
