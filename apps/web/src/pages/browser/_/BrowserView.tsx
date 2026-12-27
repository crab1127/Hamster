/** 浏览器模块主视图：Tab 条 + 地址栏 + 首页 / WebView。 */

import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";
import { TabStrip } from "./TabStrip";
import { AddressBar, type AddressBarHandle } from "./AddressBar";
import { NewTabPage } from "./NewTabPage";
import { BrowserTabPane, type TabChromeMeta } from "./BrowserTabPane";
import {
  ensureBrowserActiveTab,
  useBrowserTabStore,
} from "./tabStore";
import {
  isUrlLike,
  normalizeWebUrl,
  resolveNonUrlToSearch,
} from "./history/address";
import { useSniffIngest } from "./useSniffIngest";
import { useCaptureBridge } from "./useCaptureBridge";
import { Content } from "@/components/content";

/** 可序列化、驱动渲染的 chrome 状态 */
type ChromeState = {
  address: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  zoom: number;
};

/** 命令式动作，放 ref 里，不参与渲染比较也不原地改 state */
type ChromeActions = Pick<
  TabChromeMeta,
  | "navigate"
  | "back"
  | "forward"
  | "reload"
  | "setAddress"
  | "setEditing"
  | "setZoom"
  | "findInPage"
>;

function toNavUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  return isUrlLike(trimmed)
    ? normalizeWebUrl(trimmed)
    : resolveNonUrlToSearch(trimmed);
}

function isHttpUrlString(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function BrowserView({ moduleActive = true }: { moduleActive?: boolean }) {
  const tabs = useBrowserTabStore((s) => s.tabs);
  const activeTabId = useBrowserTabStore((s) => s.activeTabId);
  const openWebviewTab = useBrowserTabStore((s) => s.openWebviewTab);
  const setActive = useBrowserTabStore((s) => s.setActive);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const isHome = activeTab?.kind === "home";

  const [chromeByTab, setChromeByTab] = useState<Record<string, ChromeState>>({});
  const chromeActionsRef = useRef<Record<string, ChromeActions>>({});
  const addressBarRef = useRef<AddressBarHandle>(null);
  const [homeAddress, setHomeAddress] = useState("");
  // 只有被激活过的网页标签才创建原生 webview（恢复会话时不再一次性全部加载）
  const [visitedWebTabs, setVisitedWebTabs] = useState<Set<string>>(() => new Set());
  if (activeTab?.kind === "webview" && !visitedWebTabs.has(activeTab.id)) {
    // 渲染期派生状态：把当前激活的网页标签标记为已访问
    setVisitedWebTabs(new Set(visitedWebTabs).add(activeTab.id));
  }

  useSniffIngest();
  useCaptureBridge();

  useEffect(() => {
    ensureBrowserActiveTab();
  }, []);

  useEffect(() => {
    if (tabs.length > 0 && !tabs.some((t) => t.id === activeTabId)) {
      setActive(tabs[0]!.id);
    }
  }, [tabs, activeTabId, setActive]);

  // 清理已关闭标签的 chrome 状态：state 在渲染期对齐，ref 在 effect 中清理。
  const aliveTabIds = new Set(tabs.map((t) => t.id));
  const liveChromeByTab: Record<string, ChromeState> = {};
  let chromePruned = false;
  for (const [id, state] of Object.entries(chromeByTab)) {
    if (aliveTabIds.has(id)) {
      liveChromeByTab[id] = state;
    } else {
      chromePruned = true;
    }
  }
  if (chromePruned) {
    setChromeByTab(liveChromeByTab);
  }

  useEffect(() => {
    const alive = new Set(tabs.map((t) => t.id));
    for (const id of Object.keys(chromeActionsRef.current)) {
      if (!alive.has(id)) delete chromeActionsRef.current[id];
    }
  }, [tabs]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<string>("new-window-request", (event) => {
      const url = typeof event.payload === "string" ? event.payload.trim() : "";
      if (!url) return;
      // 只接受 http(s)，其它协议不开标签页
      if (!isHttpUrlString(url)) return;
      useBrowserTabStore.getState().openWebviewTab(url);
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const onChrome = useCallback((tabId: string, meta: TabChromeMeta) => {
    const {
      navigate,
      back,
      forward,
      reload,
      setAddress,
      setEditing,
      setZoom,
      findInPage,
      address,
      canGoBack,
      canGoForward,
      loading,
      zoom,
    } = meta;
    chromeActionsRef.current[tabId] = {
      navigate,
      back,
      forward,
      reload,
      setAddress,
      setEditing,
      setZoom,
      findInPage,
    };
    setChromeByTab((prev) => {
      const cur = prev[tabId];
      if (
        cur &&
        cur.address === address &&
        cur.canGoBack === canGoBack &&
        cur.canGoForward === canGoForward &&
        cur.loading === loading &&
        cur.zoom === zoom
      ) {
        return prev;
      }
      return {
        ...prev,
        [tabId]: { address, canGoBack, canGoForward, loading, zoom },
      };
    });
  }, []);

  const chromeState = activeTabId ? chromeByTab[activeTabId] : undefined;
  /** 事件回调里按需取当前标签的动作（事件期读 ref，不在渲染期读） */
  const withActions = (fn: (actions: ChromeActions) => void) => {
    const actions = activeTabId ? chromeActionsRef.current[activeTabId] : undefined;
    if (actions) fn(actions);
  };

  // 浏览器快捷键：仅在模块激活时生效（焦点在主窗 UI 上；嵌入网页内按键不会冒泡到这里）
  useEffect(() => {
    if (!moduleActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const store = useBrowserTabStore.getState();
      const list = store.tabs;
      const aid = store.activeTabId;
      const actions = aid ? chromeActionsRef.current[aid] : undefined;

      if (!mod) {
        if (e.altKey && e.key === "ArrowLeft") {
          e.preventDefault();
          actions?.back();
        } else if (e.altKey && e.key === "ArrowRight") {
          e.preventDefault();
          actions?.forward();
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "t") {
        e.preventDefault();
        if (e.shiftKey && store.closedTabs.length > 0) store.reopenClosedTab();
        else store.openHomeTab();
        return;
      }
      if (key === "w") {
        e.preventDefault();
        const cur = list.find((t) => t.id === aid);
        if (cur) store.closeTab(cur.id);
        return;
      }
      if (key === "tab") {
        e.preventDefault();
        if (list.length < 2) return;
        const idx = list.findIndex((t) => t.id === aid);
        if (idx < 0) return;
        const delta = e.shiftKey ? -1 : 1;
        const nextIdx = (idx + delta + list.length) % list.length;
        store.setActive(list[nextIdx]!.id);
        return;
      }
      if (/^[1-9]$/.test(key)) {
        e.preventDefault();
        const idx = key === "9" ? list.length - 1 : Number(key) - 1;
        const target = list[idx];
        if (target) store.setActive(target.id);
        return;
      }
      if (key === "l") {
        e.preventDefault();
        addressBarRef.current?.focusAddress();
        return;
      }
      if (key === "f") {
        e.preventDefault();
        addressBarRef.current?.openFind();
        return;
      }
      if (key === "r") {
        e.preventDefault();
        actions?.reload();
        return;
      }
      const cur = list.find((t) => t.id === aid);
      if (cur?.kind === "webview" && actions) {
        const z = cur.zoom ?? 1;
        if (key === "=" || key === "+") {
          e.preventDefault();
          actions.setZoom?.(Math.round((z + 0.1) * 100) / 100);
        } else if (key === "-") {
          e.preventDefault();
          actions.setZoom?.(Math.round((z - 0.1) * 100) / 100);
        } else if (key === "0") {
          e.preventDefault();
          actions.setZoom?.(1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [moduleActive]);

  const openUrl = useCallback(
    (input: string) => {
      const url = toNavUrl(input);
      if (!url) return;
      openWebviewTab(url);
      setHomeAddress("");
    },
    [openWebviewTab],
  );

  const addressValue = isHome
    ? homeAddress
    : (chromeState?.address ?? activeTab?.url ?? "");

  return (
    <>
      <TabStrip />
      <Content className="flex min-h-0 flex-1 flex-col">
        <AddressBar
          ref={addressBarRef}
          address={addressValue}
          canGoBack={!!chromeState?.canGoBack}
          canGoForward={!!chromeState?.canGoForward}
          loading={!!chromeState?.loading}
          zoom={chromeState?.zoom ?? 1}
          homeMode={isHome}
          onAddressChange={(v) => {
            if (isHome) setHomeAddress(v);
            else withActions((a) => a.setAddress(v));
          }}
          onEditingChange={(editing) => {
            if (!isHome) withActions((a) => a.setEditing(editing));
          }}
          onZoomChange={(z) => withActions((a) => a.setZoom(z))}
          onFind={(q, backwards) => withActions((a) => a.findInPage(q, backwards))}
          onSubmit={(v) => {
            if (isHome) {
              openUrl(v);
              return;
            }
            withActions((a) => a.navigate(v));
          }}
          onBack={() => withActions((a) => a.back())}
          onForward={() => withActions((a) => a.forward())}
          onReload={() => withActions((a) => a.reload())}
        />

        <div className="relative min-h-0 flex-1">
          {tabs.map((tab) => {
            if (tab.kind === "home") {
              const show = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  role="tabpanel"
                  id={`browser-tabpanel-${tab.id}`}
                  aria-labelledby={`browser-tab-${tab.id}`}
                  className="absolute inset-0"
                  style={{
                    visibility: show ? "visible" : "hidden",
                    pointerEvents: show ? "auto" : "none",
                    zIndex: show ? 1 : 0,
                  }}
                >
                  <NewTabPage active={show} onOpenUrl={openUrl} />
                </div>
              );
            }
            if (!visitedWebTabs.has(tab.id)) return null;
            return (
              <BrowserTabPane
                key={tab.id}
                tabId={tab.id}
                initialUrl={tab.url || "about:blank"}
                active={tab.id === activeTabId}
                moduleActive={moduleActive}
                onChrome={(meta) => onChrome(tab.id, meta)}
              />
            );
          })}
        </div>
      </Content>
    </>
  );
}
