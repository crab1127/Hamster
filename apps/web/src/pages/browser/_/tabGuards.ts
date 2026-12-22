/** 页面注入脚本 → 主窗事件的可信度校验（防其他网页伪造事件）。 */

import { useBrowserTabStore } from "./tabStore";

const LABEL_PREFIX = "embedded-webview-";

/** 嵌入页 label → tabId（格式不符返回 null） */
export function tabIdFromWebviewLabel(label: string): string | null {
  if (!label.startsWith(LABEL_PREFIX)) return null;
  const tabId = label.slice(LABEL_PREFIX.length);
  return tabId || null;
}

/** label 必须对应当前仍打开的一个网页标签，返回 tabId；否则 null */
export function knownWebTabId(label: string): string | null {
  const tabId = tabIdFromWebviewLabel(label);
  if (!tabId) return null;
  const tab = useBrowserTabStore
    .getState()
    .tabs.find((t) => t.id === tabId && t.kind === "webview");
  return tab ? tabId : null;
}

/** 事件里声称的页面 URL 必须与标签当前 URL 同源 */
export function sameOriginAsTab(tabId: string, url?: string): boolean {
  if (!url) return false;
  const tab = useBrowserTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab?.url) return false;
  try {
    return new URL(tab.url).origin === new URL(url).origin;
  } catch {
    return false;
  }
}
