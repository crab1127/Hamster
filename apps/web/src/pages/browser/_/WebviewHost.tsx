import { translate } from "@/i18n";
/** 嵌入式 WebView 宿主：create / resize / show / hide / destroy。 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/lib/env";
import { useBrowserTabStore } from "./tabStore";
import { buildWebviewLabel } from "./history/webviewLabel";

function embeddedBounds(rect: DOMRect) {
  return {
    x: rect.x,
    y: rect.y,
    width: Math.max(0, rect.width),
    height: Math.max(0, rect.height),
  };
}

interface WebviewHostProps {
  url: string;
  tabId: string;
  pageLoading?: boolean;
  /** 模块是否可见（切走模块时 hide，不销毁） */
  moduleActive: boolean;
}

export function WebviewHost({
  url,
  tabId,
  pageLoading = false,
  moduleActive,
}: WebviewHostProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [nativeReady, setNativeReady] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const activeTabId = useBrowserTabStore((s) => s.activeTabId);
  const isActiveTab = activeTabId === tabId;
  const label = buildWebviewLabel(tabId);
  const createdRef = useRef(false);
  const creatingRef = useRef(false);
  const muteAppliedRef = useRef(false);
  const labelRef = useRef(label);
  labelRef.current = label;
  const rafRef = useRef<number | null>(null);

  const destroyNative = useCallback(async () => {
    if (!createdRef.current && !creatingRef.current) return;
    createdRef.current = false;
    creatingRef.current = false;
    muteAppliedRef.current = false;
    setNativeReady(false);
    setRestoring(false);
    try {
      await invoke("close_embedded_webview", { label: labelRef.current });
    } catch (err) {
      console.error("[browser] close webview:", err);
    }
  }, []);

  const resizeToContainer = useCallback(async () => {
    if (!createdRef.current) return;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    try {
      await invoke("resize_embedded_webview", {
        label: labelRef.current,
        ...embeddedBounds(rect),
      });
    } catch {
      // not ready
    }
  }, []);

  const scheduleResize = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      void resizeToContainer();
    });
  }, [resizeToContainer]);

  useEffect(() => {
    if (!isTauri() || !isActiveTab || !moduleActive) return;

    let cancelled = false;

    const waitForBounds = async (): Promise<DOMRect | null> => {
      const container = containerRef.current;
      if (!container) return null;
      for (let i = 0; i < 30; i++) {
        if (cancelled) return null;
        const rect = container.getBoundingClientRect();
        if (rect.width >= 1 && rect.height >= 1) return rect;
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
      }
      return container.getBoundingClientRect();
    };

    const ensureWebview = async () => {
      if (createdRef.current || creatingRef.current) return;
      creatingRef.current = true;
      if (!cancelled) setRestoring(true);
      try {
        const rect = await waitForBounds();
        if (cancelled || !rect || rect.width < 1 || rect.height < 1) {
          throw new Error(translate("容器尺寸未就绪"));
        }
        const b = embeddedBounds(rect);
        await invoke("create_embedded_webview", { label, url, ...b });
        if (cancelled) return;
        createdRef.current = true;
        muteAppliedRef.current = false;
        await invoke("resize_embedded_webview", { label, ...b }).catch(() => {});
        await invoke("show_embedded_webview", { label }).catch(() => {});
        if (!cancelled) setNativeReady(true);

        const muted = useBrowserTabStore
          .getState()
          .tabs.find((t) => t.id === tabId)?.audioMuted;
        if (muted && !muteAppliedRef.current) {
          muteAppliedRef.current = true;
          await invoke("set_embedded_webview_muted", { label, muted: true }).catch(
            () => {},
          );
        }
        if (!cancelled) setError(null);
      } catch (err) {
        console.error("[browser] create webview:", err);
        if (!cancelled) {
          setRestoring(false);
          setNativeReady(false);
          setError(
            translate("创建 webview 失败：{{p0}}", { p0: err instanceof Error ? err.message : String(err) }),
          );
        }
      } finally {
        creatingRef.current = false;
        if (!cancelled) setRestoring(false);
      }
    };

    void ensureWebview();
    return () => {
      cancelled = true;
    };
  }, [url, label, isActiveTab, tabId, moduleActive]);

  useEffect(() => {
    if (!isTauri()) return;
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      createdRef.current = false;
      creatingRef.current = false;
      muteAppliedRef.current = false;
      setNativeReady(false);
      // Tab 还在 store 里（切模块 KeepAlive / 短暂卸载）→ 只 hide，保留页面。
      // Tab 已关闭 → close 销毁。
      const tabAlive = useBrowserTabStore
        .getState()
        .tabs.some((t) => t.id === tabId && t.kind === "webview");
      if (tabAlive) {
        void invoke("hide_embedded_webview", { label }).catch(() => {});
        return;
      }
      void invoke("hide_embedded_webview", { label })
        .catch(() => {})
        .finally(() => {
          void invoke("close_embedded_webview", { label }).catch(() => {});
        });
    };
  }, [label, tabId]);

  useEffect(() => {
    if (!isTauri() || !createdRef.current) return;
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(container);
    window.addEventListener("resize", scheduleResize);
    scheduleResize();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", scheduleResize);
    };
  }, [scheduleResize, nativeReady]);

  useLayoutEffect(() => {
    if (!isTauri() || !nativeReady || !createdRef.current) return;
    let cancelled = false;
    const sync = async () => {
      const shouldShow = moduleActive && isActiveTab;
      if (shouldShow) {
        await resizeToContainer();
        if (cancelled) return;
        await invoke("show_embedded_webview", { label }).catch(() => {});
      } else {
        await invoke("hide_embedded_webview", { label }).catch(() => {});
      }
    };
    void sync();
    return () => {
      cancelled = true;
    };
  }, [isActiveTab, moduleActive, label, resizeToContainer, nativeReady]);

  if (!isTauri()) {
    return (
      <div className="flex h-full items-center justify-center bg-muted/30 p-8 text-center">
        <p className="max-w-sm text-sm text-muted-foreground">
          {" "}{translate("应用内浏览需要桌面端。请使用桌面客户端打开网页。")}{" "}</p>
      </div>
    );
  }

  const showBar = pageLoading && !error && isActiveTab && moduleActive;

  return (
    <div
      ref={containerRef}
      className="relative h-full min-w-0 flex-1 overflow-hidden bg-background"
    >
      {showBar ? (
        <div
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden"
          aria-hidden
        >
          <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/70" />
        </div>
      ) : null}

      {restoring && isActiveTab && !error ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/80">
          <p className="text-sm text-muted-foreground">{translate("正在加载页面…")}</p>
        </div>
      ) : null}

      {error && isActiveTab ? (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background px-6">
          <p className="max-w-md text-center text-sm text-destructive">{error}</p>
          <button
            type="button"
            className="text-sm text-foreground underline-offset-2 hover:underline"
            onClick={() => {
              setError(null);
              void destroyNative().then(() => {
                createdRef.current = false;
                setNativeReady(false);
              });
            }}
          >
            {" "}{translate("重试")}{" "}</button>
        </div>
      ) : null}
    </div>
  );
}
