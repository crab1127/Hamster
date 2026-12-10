/** 浏览器模块主视图：Tab 条 + 地址栏 + 首页 / WebView。 */

import { useCallback, useEffect, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";
import { TabStrip } from "./TabStrip";
import { AddressBar } from "./AddressBar";
import { NewTabPage } from "./NewTabPage";
import { BrowserTabPane } from "./BrowserTabPane";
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

type ChromeMeta = {
  address: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  navigate: (input: string) => void;
  back: () => void;
  forward: () => void;
  reload: () => void;
  setAddress: (v: string) => void;
};

function toNavUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  return isUrlLike(trimmed)
    ? normalizeWebUrl(trimmed)
    : resolveNonUrlToSearch(trimmed);
}

export function BrowserView({ moduleActive = true }: { moduleActive?: boolean }) {
  const tabs = useBrowserTabStore((s) => s.tabs);
  const activeTabId = useBrowserTabStore((s) => s.activeTabId);
  const openWebviewTab = useBrowserTabStore((s) => s.openWebviewTab);
  const setActive = useBrowserTabStore((s) => s.setActive);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const isHome = activeTab?.kind === "home";

  const [chromeByTab, setChromeByTab] = useState<Record<string, ChromeMeta>>({});
  const [homeAddress, setHomeAddress] = useState("");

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

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<string>("new-window-request", (event) => {
      const url = typeof event.payload === "string" ? event.payload.trim() : "";
      if (!url) return;
      const lower = url.toLowerCase();
      if (
        lower.startsWith("javascript:") ||
        lower.startsWith("data:") ||
        lower === "about:blank" ||
        lower.startsWith("about:blank#")
      ) {
        return;
      }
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

  const onChrome = useCallback((tabId: string, meta: ChromeMeta) => {
    setChromeByTab((prev) => {
      const cur = prev[tabId];
      if (
        cur &&
        cur.address === meta.address &&
        cur.canGoBack === meta.canGoBack &&
        cur.canGoForward === meta.canGoForward &&
        cur.loading === meta.loading
      ) {
        // 只刷新 handler，避免无关 setState
        cur.navigate = meta.navigate;
        cur.back = meta.back;
        cur.forward = meta.forward;
        cur.reload = meta.reload;
        cur.setAddress = meta.setAddress;
        return prev;
      }
      return { ...prev, [tabId]: meta };
    });
  }, []);

  const activeChrome = activeTabId ? chromeByTab[activeTabId] : undefined;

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
    : (activeChrome?.address ?? activeTab?.url ?? "");

  return (
    <>
      <TabStrip />
      <Content className="flex min-h-0 flex-1 flex-col">
        <AddressBar
          address={addressValue}
          canGoBack={!!activeChrome?.canGoBack}
          canGoForward={!!activeChrome?.canGoForward}
          loading={!!activeChrome?.loading}
          homeMode={isHome}
          onAddressChange={(v) => {
            if (isHome) setHomeAddress(v);
            else activeChrome?.setAddress(v);
          }}
          onSubmit={(v) => {
            if (isHome) {
              openUrl(v);
              return;
            }
            activeChrome?.navigate(v);
          }}
          onBack={() => activeChrome?.back()}
          onForward={() => activeChrome?.forward()}
          onReload={() => activeChrome?.reload()}
        />

        <div className="relative min-h-0 flex-1">
          {tabs.map((tab) => {
            if (tab.kind === "home") {
              const show = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  className="absolute inset-0"
                  style={{
                    visibility: show ? "visible" : "hidden",
                    pointerEvents: show ? "auto" : "none",
                    zIndex: show ? 1 : 0,
                  }}
                >
                  <NewTabPage onOpenUrl={openUrl} />
                </div>
              );
            }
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
