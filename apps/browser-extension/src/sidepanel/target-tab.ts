/**
 * 侧栏要嗅探的是「面板所在窗口里当前激活的那个标签页」。
 *
 * 侧栏本身不是标签页，`chrome.tabs.query({ active: true, currentWindow: true })` 在
 * 面板上下文里拿到的就是同窗口的激活页（迭代 20 §4.5 要求实测）。这里先按
 * `chrome.windows.getCurrent()` 取窗口 id 再查，拿不到才退回 lastFocusedWindow。
 */
export interface TargetTab {
  id: number;
  url: string;
  title: string;
}

/**
 * 解析结果带原因。
 *
 * `timeout` 是个必须单独区分的情况：扩展在 `edge://extensions` / `chrome://extensions`
 * 里被重载之后，**已经打开着的侧栏页面会变成一个孤儿上下文**——`chrome.*` 的 Promise
 * 有时不回包也不报错（实测：既不 resolve 也不 reject）。这时候 UI 拿不到标签页，
 * 也就永远进不了「请求嗅探」那一步，只能原地骨架屏；而且用户点「刷新页面」没用，
 * 因为问题不在网页。所以这里给一个截止时间，把这种死等变成能说清原因的失败。
 */
export type TargetTabResult = { tab: TargetTab | null; reason: "ok" | "none" | "timeout" };

/** 扩展上下文正常时是毫秒级；1.5s 还没回就是那套 API 已经不工作了。 */
const RESOLVE_TIMEOUT_MS = 1_500;

async function queryTargetTab(): Promise<TargetTab | null> {
  const queries: chrome.tabs.QueryInfo[] = [];

  try {
    const current = await chrome.windows.getCurrent();
    if (current.id !== undefined) {
      queries.push({ active: true, windowId: current.id });
    }
  } catch {
    // 拿不到窗口（极少数环境）就走下面的兜底查询。
  }
  queries.push({ active: true, lastFocusedWindow: true });

  for (const query of queries) {
    try {
      const [tab] = await chrome.tabs.query(query);
      if (tab?.id !== undefined) {
        return { id: tab.id, url: tab.url ?? "", title: tab.title ?? "" };
      }
    } catch {
      // 换下一种查询方式。
    }
  }
  return null;
}

export function resolveTargetTab(timeoutMs = RESOLVE_TIMEOUT_MS): Promise<TargetTabResult> {
  let settled = false;

  const task = queryTargetTab().then(
    (tab): TargetTabResult => {
      settled = true;
      return { tab, reason: tab === null ? "none" : "ok" };
    },
    (): TargetTabResult => {
      settled = true;
      return { tab: null, reason: "none" };
    },
  );

  return Promise.race([
    task,
    new Promise<TargetTabResult>((resolve) => {
      setTimeout(() => {
        if (!settled) {
          resolve({ tab: null, reason: "timeout" });
        }
      }, timeoutMs);
    }),
  ]);
}

/** 只有 http(s) 页面有内容脚本；chrome://、扩展商店、PDF 预览都没有。 */
export function isSniffable(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}
