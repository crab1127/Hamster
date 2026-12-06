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

export async function resolveTargetTab(): Promise<TargetTab | null> {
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

/** 只有 http(s) 页面有内容脚本；chrome://、扩展商店、PDF 预览都没有。 */
export function isSniffable(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}
