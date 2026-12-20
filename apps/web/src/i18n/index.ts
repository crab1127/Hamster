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
 * - web 允许用户手动切换：语言写入 localStorage（首帧同步可读）。语言是纯本地偏好，
 *   不写入服务端 `app_settings`（换设备/清缓存后按浏览器语言探测回落）。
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

/** 切换应用语言：i18next + localStorage + 整页重载。 */
export async function changeAppLocale(locale: Locale): Promise<void> {
  await changeLocale(i18n, locale, { storage: localeStorage });
  // 模块顶层有若干翻译后的静态选项表（筛选项、排序项等），整页重载保证它们同步切语言。
  // 保留整页 reload 作为唯一刷新机制：它同时刷新静态选项表，不依赖组件树重挂载。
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
