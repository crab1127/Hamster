import {
  LOCALE_STORAGE_KEY,
  changeLocale,
  createLocaleStorage,
  type Locale,
} from "@hdm/i18n";
import { createReactI18n } from "@hdm/i18n/react";
import appZh from "./locales/zh-CN/app";
import appEn from "./locales/en-US/app";
import autoEn from "./locales/en-US/auto";
import settingsZh from "./locales/zh-CN/settings";
import settingsEn from "./locales/en-US/settings";

/**
 * web 端 i18n 入口。
 *
 * - 语言资源内联（包内 `common` + 本 app 的 `app` 命名空间），
 *   桌面端 Tauri CSP 与离线场景都不依赖网络拉取。
 * - web 允许用户手动切换：语言写入 localStorage（首帧同步可读）并同步到服务端
 *   `app_settings` 的 `ui.locale`，与主题（theme/theme.ts）同一套持久化模式。
 * - 未手动选择时按 `navigator.languages` 探测，回退 `zh-CN`。
 */

const localeStorage = createLocaleStorage(LOCALE_STORAGE_KEY);

export const i18n = createReactI18n({
  resources: {
    "zh-CN": { app: appZh, settings: settingsZh },
    "en-US": { app: appEn, common: autoEn, settings: settingsEn },
  },
  namespaces: ["app", "settings"],
  storage: localeStorage,
});

/**
 * 把语言偏好同步到服务端 `app_settings`。
 * 失败不影响本地切换——离线时 localStorage 仍是权威。
 */
export async function persistLocale(locale: Locale): Promise<void> {
  try {
    // 动态导入避免与 api/client 形成循环（client 依赖全局 translate）。
    const { getApiBaseUrl } = await import("@/api/client");
    const { authHeaders } = await import("@/lib/authToken");
    const base = await getApiBaseUrl();
    await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      credentials: "same-origin",
      body: JSON.stringify({ values: { "ui.locale": locale } }),
    });
  } catch {
    // 服务未就绪 / 离线：localStorage 已写入，本次会话照常生效。
  }
}

/** 切换应用语言：i18next + localStorage + 服务端 + `<html lang>`。 */
export async function changeAppLocale(locale: Locale): Promise<void> {
  await changeLocale(i18n, locale, { storage: localeStorage });
  await persistLocale(locale);
  // 模块顶层有若干翻译后的静态选项表（筛选项、排序项等），整页重载保证它们同步切语言。
  if (typeof window !== "undefined") {
    window.location.reload();
  }
}

/**
 * 非 Hook 的全局取词函数：以中文原文作为 key（英文资源里维护映射）。
 * 组件里也可用 `useTranslation(...)` 按命名空间取语义 key。
 */
export function translate(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, { ...options, ns: "common" });
}
