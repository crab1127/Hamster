import { createI18n } from "@hdm/i18n";
import extZh from "./locales/zh-CN/ext";
import extEn from "./locales/en-US/ext";

/**
 * 扩展非 React 环境（service worker / content script / shared 工具）共用的 i18n 实例。
 *
 * 只带 `ext` 命名空间，避免把侧栏的 React 绑定与 `panel` 文案打进后台与页面脚本。
 * 语言同样跟随浏览器（不持久化），由 preferredBrowserLocale() 决定。
 */
function preferredBrowserLocale(): string | null {
  try {
    if (typeof chrome !== "undefined" && chrome.i18n?.getUILanguage) {
      const value = chrome.i18n.getUILanguage();
      if (value) {
        return value;
      }
    }
  } catch {
    // 非扩展环境（如单测）忽略，回退 navigator。
  }
  if (typeof navigator !== "undefined") {
    return navigator.languages?.[0] ?? navigator.language ?? null;
  }
  return null;
}

export const coreI18n = createI18n({
  resources: {
    "zh-CN": { ext: extZh },
    "en-US": { ext: extEn },
  },
  namespaces: ["ext"],
  preferred: preferredBrowserLocale(),
});

/** 供非 React 模块调用的 `ext` 命名空间取词函数。 */
export function t(
  key: string,
  options?: Record<string, unknown>,
): string {
  return coreI18n.t(key, { ns: "ext", ...options });
}
