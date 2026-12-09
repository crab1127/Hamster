import { useCallback, useRef, useState } from "react";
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
  spineRef.current = spine;
  const skipSpinePushRef = useRef(false);
  const pendingRecordRef = useRef(false);

  const commitUrl = useCallback(
    (next: string, _reason: UrlCommitReason | null) => {
      setUrl(next);
      updateWebviewUrl(tabId, next);
      const kw = keywordFromAddressUrl(next);
      setAddressDraft(kw ?? next);
    },
    [tabId, updateWebviewUrl],
  );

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
      void navigateTo(target);
    },
    [navigateTo],
  );

  const back = useCallback(async () => {
    if (!spineCanGoBack(spine)) return;
    pendingRecordRef.current = false;
    skipSpinePushRef.current = true;
    const next = spineBack(spine);
    setSpine(next);
    const nextUrl = spineCurrentUrl(next);
    if (nextUrl) commitUrl(nextUrl, "traverse");
    await webviewHistoryBack(tabId);
  }, [commitUrl, spine, tabId]);

  const forward = useCallback(async () => {
    if (!spineCanGoForward(spine)) return;
    pendingRecordRef.current = false;
    skipSpinePushRef.current = true;
    const next = spineForward(spine);
    setSpine(next);
    const nextUrl = spineCurrentUrl(next);
    if (nextUrl) commitUrl(nextUrl, "traverse");
    await webviewHistoryForward(tabId);
  }, [commitUrl, spine, tabId]);

  const reload = useCallback(async () => {
    if (!url) return;
    await reloadEmbeddedWebview(tabId);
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
