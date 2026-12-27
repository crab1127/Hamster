import { useCallback, useEffect, useRef, useState } from "react";
import {
  isUrlLike,
  keywordFromAddressUrl,
  normalizeWebUrl,
  resolveNonUrlToSearch,
} from "./address";
import { navigateEmbeddedWebview } from "./webviewNavigate";
import { webviewHistoryBack, webviewHistoryForward } from "./webviewHistory";
import { reloadEmbeddedWebview } from "./webviewReload";
import {
  createSpine,
  spineBack,
  spineCanGoBack,
  spineCanGoForward,
  spineCurrentUrl,
  spineForward,
  spineGoTo,
  spinePush,
  spineReplaceCurrent,
  type WebviewSpine,
} from "./webviewSpine";

export interface BrowserHistory {
  address: string;
  setAddress: (value: string) => void;
  /** 地址栏聚焦编辑中：此时页面自身跳转不再覆盖输入内容 */
  setEditing: (editing: boolean) => void;
  canGoBack: boolean;
  canGoForward: boolean;
  url: string;
  back: () => Promise<void>;
  forward: () => Promise<void>;
  reload: () => Promise<void>;
  navigate: (input: string) => void;
  onWebviewUrlChanged: (url: string) => void;
}

type UrlCommitReason = "navigate" | "traverse" | "inPage";

interface Options {
  tabId: string;
  initialUrl: string;
  updateWebviewUrl: (tabId: string, url: string) => void;
}

export function useBrowserHistory(options: Options): BrowserHistory {
  const { tabId, initialUrl, updateWebviewUrl } = options;

  const [url, setUrl] = useState(initialUrl);
  const [addressDraft, setAddressDraft] = useState<string | null>(null);
  const [spine, setSpine] = useState<WebviewSpine>(() => createSpine(initialUrl));
  const spineRef = useRef(spine);
  useEffect(() => {
    spineRef.current = spine;
  }, [spine]);
  const skipSpinePushRef = useRef(false);
  const pendingRecordRef = useRef(false);
  const editingRef = useRef(false);

  const commitUrl = useCallback(
    (next: string, _reason: UrlCommitReason | null) => {
      setUrl(next);
      updateWebviewUrl(tabId, next);
      if (editingRef.current) return;
      const kw = keywordFromAddressUrl(next);
      setAddressDraft(kw ?? next);
    },
    [tabId, updateWebviewUrl],
  );

  const setEditing = useCallback((editing: boolean) => {
    editingRef.current = editing;
    // 结束编辑（失焦且未提交）时丢弃草稿，地址栏回到真实 URL
    if (!editing) setAddressDraft(null);
  }, []);

  const navigateTo = useCallback(
    async (nextUrl: string) => {
      pendingRecordRef.current = true;
      skipSpinePushRef.current = true;
      setSpine((s) => spineReplaceCurrent(s, nextUrl));
      commitUrl(nextUrl, null);
      await navigateEmbeddedWebview(tabId, nextUrl);
    },
    [commitUrl, tabId],
  );

  const navigate = useCallback(
    (input: string) => {
      const trimmed = input.trim();
      if (!trimmed) return;
      const target = isUrlLike(trimmed)
        ? normalizeWebUrl(trimmed)
        : resolveNonUrlToSearch(trimmed);
      // 提交即结束编辑态，让后续 commitUrl 正常回写地址栏
      editingRef.current = false;
      void navigateTo(target).catch((err) => {
        console.warn("[browser] navigate failed:", err);
      });
    },
    [navigateTo],
  );

  const back = useCallback(async () => {
    const cur = spine;
    if (!spineCanGoBack(cur)) return;
    pendingRecordRef.current = false;
    skipSpinePushRef.current = true;
    const next = spineBack(cur);
    setSpine(next);
    const nextUrl = spineCurrentUrl(next);
    if (nextUrl) commitUrl(nextUrl, "traverse");
    try {
      await webviewHistoryBack(tabId);
    } catch (err) {
      // 原生侧没退成功：回滚本地历史，避免地址栏与页面脱节
      setSpine(cur);
      const curUrl = spineCurrentUrl(cur);
      if (curUrl) commitUrl(curUrl, null);
      console.warn("[browser] back failed:", err);
    }
  }, [commitUrl, spine, tabId]);

  const forward = useCallback(async () => {
    const cur = spine;
    if (!spineCanGoForward(cur)) return;
    pendingRecordRef.current = false;
    skipSpinePushRef.current = true;
    const next = spineForward(cur);
    setSpine(next);
    const nextUrl = spineCurrentUrl(next);
    if (nextUrl) commitUrl(nextUrl, "traverse");
    try {
      await webviewHistoryForward(tabId);
    } catch (err) {
      setSpine(cur);
      const curUrl = spineCurrentUrl(cur);
      if (curUrl) commitUrl(curUrl, null);
      console.warn("[browser] forward failed:", err);
    }
  }, [commitUrl, spine, tabId]);

  const reload = useCallback(async () => {
    if (!url) return;
    try {
      await reloadEmbeddedWebview(tabId);
    } catch (err) {
      console.warn("[browser] reload failed:", err);
    }
  }, [tabId, url]);

  const onWebviewUrlChanged = useCallback(
    (nextUrl: string) => {
      if (skipSpinePushRef.current) {
        skipSpinePushRef.current = false;
        const shouldRecord = pendingRecordRef.current;
        pendingRecordRef.current = false;
        commitUrl(nextUrl, shouldRecord ? "navigate" : null);
        setSpine((s) => spineReplaceCurrent(s, nextUrl));
        return;
      }

      const prev = spineRef.current;
      if (prev.urls[prev.index] === nextUrl) {
        commitUrl(nextUrl, null);
        return;
      }
      const backIdx = prev.index - 1;
      if (backIdx >= 0 && prev.urls[backIdx] === nextUrl) {
        setSpine(spineGoTo(prev, backIdx));
        commitUrl(nextUrl, "traverse");
        return;
      }
      const fwdIdx = prev.index + 1;
      if (fwdIdx < prev.urls.length && prev.urls[fwdIdx] === nextUrl) {
        setSpine(spineGoTo(prev, fwdIdx));
        commitUrl(nextUrl, "traverse");
        return;
      }

      setSpine(spinePush(prev, nextUrl));
      commitUrl(nextUrl, "inPage");
    },
    [commitUrl],
  );

  const address = addressDraft ?? keywordFromAddressUrl(url) ?? url;

  return {
    address,
    setAddress: setAddressDraft,
    setEditing,
    canGoBack: spineCanGoBack(spine),
    canGoForward: spineCanGoForward(spine),
    url,
    back,
    forward,
    reload,
    navigate,
    onWebviewUrlChanged,
  };
}
