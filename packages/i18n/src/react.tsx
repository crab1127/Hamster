import type { ReactNode } from "react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next, useTranslation } from "react-i18next";
import { initInstance, type CreateI18nOptions, type I18n } from "./core";
import { DEFAULT_LOCALE, normalizeLocale, type Locale } from "./locale";

// 各 app 统一从 `@hdm/i18n/react` 取 React 绑定，不再各自依赖 react-i18next。
export { useTranslation, Trans } from "react-i18next";

/**
 * React 绑定：独立入口，只有用到 React 的 app（web / extension sidepanel）才需要引。
 * 非 React 环境（background / content script）从 `@hdm/i18n` 取 `createI18n`。
 */

/** 创建带 react-i18next 绑定的独立 i18next 实例（应用入口调用一次）。 */
export function createReactI18n(options: CreateI18nOptions = {}): I18n {
  const instance = i18next.createInstance();
  instance.use(initReactI18next);
  return initInstance(instance, options);
}

/** 把实例挂进 React 树；`useTranslation()` 在内部自动读到该实例与最新语言。 */
export function I18nProvider({ i18n, children }: { i18n: I18n; children: ReactNode }) {
  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
}

/** 读取当前生效的语言（响应式，切换语言时触发重渲染）。 */
export function useLocale(): Locale {
  const { i18n } = useTranslation();
  return normalizeLocale(i18n.resolvedLanguage ?? i18n.language) ?? DEFAULT_LOCALE;
}
