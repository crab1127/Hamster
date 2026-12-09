/** 单个网页 Tab：历史 + WebviewHost + 事件。 */

import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";
import { useBrowserTabStore } from "./tabStore";
import { WebviewHost } from "./WebviewHost";
import {
  buildWebviewLabel,
  reloadEmbeddedWebview,
  setEmbeddedWebviewMuted,
  useBrowserHistory,
} from "./history";

interface BrowserTabPaneProps {
  tabId: string;
  initialUrl: string;
  active: boolean;
  moduleActive: boolean;
  onChrome: (meta: {
    address: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    navigate: (input: string) => void;
    back: () => void;
    forward: () => void;
    reload: () => void;
    setAddress: (v: string) => void;
  }) => void;
}

export function BrowserTabPane({
  tabId,
  initialUrl,
  active,
  moduleActive,
  onChrome,
}: BrowserTabPaneProps) {
  const updateUrl = useBrowserTabStore((s) => s.updateUrl);
  const updateTitle = useBrowserTabStore((s) => s.updateTitle);
  const updateAudio = useBrowserTabStore((s) => s.updateAudio);

  const history = useBrowserHistory({
    tabId,
    initialUrl,
    updateWebviewUrl: updateUrl,
  });
  const historyRef = useRef(history);
  historyRef.current = history;
  const [pageLoading, setPageLoading] = useState(false);

  useEffect(() => {
    if (!active) return;
    onChrome({
      address: history.address,
      canGoBack: history.canGoBack,
      canGoForward: history.canGoForward,
      loading: pageLoading,
      navigate: (input) => historyRef.current.navigate(input),
      back: () => void historyRef.current.back(),
      forward: () => void historyRef.current.forward(),
      reload: () => void historyRef.current.reload(),
      setAddress: (v) => historyRef.current.setAddress(v),
    });
  }, [
    active,
    history.address,
    history.canGoBack,
    history.canGoForward,
    pageLoading,
    onChrome,
  ]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const label = buildWebviewLabel(tabId);

    const track = (p: Promise<UnlistenFn>) => {
      void p.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });
    };

    track(
      listen<{ label: string; url: string }>("webview-url-changed", (event) => {
        if (event.payload.label !== label) return;
        historyRef.current.onWebviewUrlChanged(event.payload.url);
        const muted = useBrowserTabStore
          .getState()
          .tabs.find((t) => t.id === tabId)?.audioMuted;
        if (muted) {
          void setEmbeddedWebviewMuted(tabId, true).catch(() => {});
        }
      }),
    );

    track(
      listen<{ label: string; title: string }>("webview-title-changed", (event) => {
        if (event.payload.label !== label) return;
        updateTitle(tabId, event.payload.title);
      }),
    );

    track(
      listen<{ label: string; playing: boolean; muted: boolean }>(
        "webview-audio-changed",
        (event) => {
          if (event.payload.label !== label) return;
          updateAudio(tabId, {
            playing: event.payload.playing,
            muted: event.payload.muted,
          });
        },
      ),
    );

    track(
      listen<{ label: string; loading: boolean }>("webview-loading", (event) => {
        if (event.payload.label !== label) return;
        setPageLoading(event.payload.loading);
      }),
    );

    // 整页 OAuth 改弹窗登录成功后：刷新原 Tab 以拿到会话 Cookie
    track(
      listen<{ label: string }>("oauth-login-finished", (event) => {
        if (event.payload.label !== label) return;
        void reloadEmbeddedWebview(tabId).catch(() => {});
      }),
    );

    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, [tabId, updateTitle, updateAudio]);

  return (
    <div
      className="absolute inset-0 flex flex-col"
      style={{
        visibility: active ? "visible" : "hidden",
        pointerEvents: active ? "auto" : "none",
        zIndex: active ? 1 : 0,
      }}
    >
      <WebviewHost
        tabId={tabId}
        url={history.url || initialUrl}
        pageLoading={pageLoading}
        moduleActive={moduleActive && active}
      />
    </div>
  );
}
