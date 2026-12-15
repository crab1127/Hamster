import { createReactI18n } from "@hdm/i18n/react";
import panelZh from "./locales/zh-CN/panel";
import panelEn from "./locales/en-US/panel";

/**
 * 扩展跟随浏览器界面语言，不提供手动切换、也不持久化：
 * 每次打开侧栏按当前浏览器语言重新探测。
 *
 * 优先 `chrome.i18n.getUILanguage()`（与扩展 manifest / 浏览器菜单语言一致），
 * 取不到时回退 `navigator.languages`，最终回退 `zh-CN`。
 */
export function preferredBrowserLocale(): string | null {
  try {
    if (typeof chrome !== "undefined" && chrome.i18n?.getUILanguage) {
      const value = chrome.i18n.getUILanguage();
      if (value) {
        return value;
      }
    }
  } catch {
    /* 非扩展环境（如单测）忽略，继续用 navigator */
  }
  if (typeof navigator !== "undefined") {
    return navigator.languages?.[0] ?? navigator.language ?? null;
  }
  return null;
}

export const i18n = createReactI18n({
  resources: {
    "zh-CN": { panel: panelZh },
    "en-US": { panel: panelEn },
  },
  namespaces: ["panel"],
  preferred: preferredBrowserLocale(),
});
