import { translate } from "@/i18n";
/** 浏览器 Tab 原生右键菜单（Tauri Menu.popup，避免被嵌入 WebView 盖住）。 */

import type { MouseEvent as ReactMouseEvent } from "react";
import { Menu, MenuItem } from "@tauri-apps/api/menu";
import { isTauri } from "@/lib/env";
import {
  reloadEmbeddedWebview,
  setEmbeddedWebviewMuted,
} from "./history";
import { useBrowserTabStore, type BrowserTab } from "./tabStore";

const IDS = {
  reload: "browser-tab:reload",
  new: "browser-tab:new",
  duplicate: "browser-tab:duplicate",
  mute: "browser-tab:mute",
  close: "browser-tab:close",
  closeOthers: "browser-tab:close-others",
  closeRight: "browser-tab:close-right",
} as const;

type MenuTarget =
  | { kind: "tab"; tabId: string }
  | { kind: "strip" };

let target: MenuTarget | null = null;

type TabMenuBundle = {
  tabMenu: Menu;
  stripMenu: Menu;
  reload: MenuItem;
  duplicate: MenuItem;
  mute: MenuItem;
  close: MenuItem;
  closeOthers: MenuItem;
  closeRight: MenuItem;
};

let bundlePromise: Promise<TabMenuBundle> | null = null;

function currentTab(): BrowserTab | undefined {
  const current = target;
  if (current?.kind !== "tab") return undefined;
  return useBrowserTabStore.getState().tabs.find((t) => t.id === current.tabId);
}

function runAction(id: string) {
  const store = useBrowserTabStore.getState();
  const tab = currentTab();

  switch (id) {
    case IDS.reload: {
      if (tab?.kind === "webview") {
        void reloadEmbeddedWebview(tab.id).catch(() => {});
      }
      break;
    }
    case IDS.new:
      store.openHomeTab();
      break;
    case IDS.duplicate:
      if (tab) store.duplicateTab(tab.id);
      break;
    case IDS.mute: {
      if (!tab || tab.kind !== "webview") break;
      const next = !tab.audioMuted;
      store.setMuted(tab.id, next);
      void setEmbeddedWebviewMuted(tab.id, next).catch(() => {});
      break;
    }
    case IDS.close:
      if (tab) store.closeTab(tab.id);
      break;
    case IDS.closeOthers:
      if (tab) store.closeOtherTabs(tab.id);
      break;
    case IDS.closeRight:
      if (tab) store.closeTabsToTheRight(tab.id);
      break;
    default:
      break;
  }
}

async function ensureMenus(): Promise<TabMenuBundle> {
  if (bundlePromise) return bundlePromise;

  bundlePromise = (async () => {
    const reload = await MenuItem.new({
      id: IDS.reload,
      text: translate("重新加载"),
      action: runAction,
    });
    const newTab = await MenuItem.new({
      id: IDS.new,
      text: translate("新建标签页"),
      action: runAction,
    });
    const newTabStrip = await MenuItem.new({
      id: IDS.new,
      text: translate("新建标签页"),
      action: runAction,
    });
    const duplicate = await MenuItem.new({
      id: IDS.duplicate,
      text: translate("复制标签页"),
      action: runAction,
    });
    const mute = await MenuItem.new({
      id: IDS.mute,
      text: translate("静音此标签页"),
      action: runAction,
    });
    const close = await MenuItem.new({
      id: IDS.close,
      text: translate("关闭标签页"),
      action: runAction,
    });
    const closeOthers = await MenuItem.new({
      id: IDS.closeOthers,
      text: translate("关闭其他标签页"),
      action: runAction,
    });
    const closeRight = await MenuItem.new({
      id: IDS.closeRight,
      text: translate("关闭右侧标签页"),
      action: runAction,
    });

    const tabMenu = await Menu.new({
      items: [
        reload,
        newTab,
        duplicate,
        mute,
        { item: "Separator" },
        close,
        closeOthers,
        closeRight,
      ],
    });

    const stripMenu = await Menu.new({
      items: [newTabStrip],
    });

    return {
      tabMenu,
      stripMenu,
      reload,
      duplicate,
      mute,
      close,
      closeOthers,
      closeRight,
    };
  })();

  return bundlePromise;
}

async function syncTabItems(bundle: TabMenuBundle, tab: BrowserTab) {
  const { tabs } = useBrowserTabStore.getState();
  const idx = tabs.findIndex((t) => t.id === tab.id);
  const isWebview = tab.kind === "webview";
  const hasOtherClosable = tabs.some((t) => t.id !== tab.id && t.closable);
  const hasRightClosable =
    idx >= 0 && tabs.slice(idx + 1).some((t) => t.closable);

  await Promise.all([
    bundle.reload.setEnabled(isWebview),
    bundle.duplicate.setEnabled(tab.kind === "home" || !!tab.url),
    bundle.mute.setText(tab.audioMuted ? translate("取消静音") : translate("静音此标签页")),
    bundle.mute.setEnabled(isWebview),
    bundle.close.setEnabled(tab.closable),
    bundle.closeOthers.setEnabled(hasOtherClosable),
    bundle.closeRight.setEnabled(hasRightClosable),
  ]);
}

/** Tab 芯片右键。须同步调用 preventDefault（在任何 await 之前）。 */
export function openTabContextMenu(
  event: ReactMouseEvent,
  tabId: string,
): void {
  if (!isTauri()) return;
  event.preventDefault();
  event.stopPropagation();

  useBrowserTabStore.getState().setActive(tabId);
  target = { kind: "tab", tabId };

  void (async () => {
    const bundle = await ensureMenus();
    const tab = useBrowserTabStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    await syncTabItems(bundle, tab);
    await bundle.tabMenu.popup();
  })();
}

/** Tab 条空白处右键。 */
export function openStripContextMenu(event: ReactMouseEvent): void {
  if (!isTauri()) return;
  // 点在芯片上时由芯片自己处理
  const el = event.target;
  if (el instanceof Element && el.closest('[role="tab"]')) return;

  event.preventDefault();
  target = { kind: "strip" };

  void (async () => {
    const bundle = await ensureMenus();
    await bundle.stripMenu.popup();
  })();
}
