import i18next, { type i18n as I18n, type InitOptions, type Resource } from "i18next";
import {
  DEFAULT_LOCALE,
  browserLanguages,
  detectLocale,
  normalizeLocale,
  type Locale,
  type LocaleStorage,
} from "./locale";
import zhCN from "./locales/zh-CN/common";
import enUS from "./locales/en-US/common";

/**
 * i18n 核心：不依赖 React。
 *
 * - `createI18n` 返回独立实例；`initI18n` 初始化默认全局实例，
 *   供 service worker / content script 这类非 React 环境使用。
 * - React 绑定（`createReactI18n` / `I18nProvider`）在 `@hdm/i18n/react`，
 *   避免非 React 入口把 React 打进产物。
 * - 资源一律内联 import：Tauri 桌面端的 CSP 与浏览器扩展都不适合运行时拉取语言包。
 */

export type ResourceNode = { [key: string]: string | ResourceNode };
export type ResourceLanguage = { [namespace: string]: ResourceNode };
export type AppResources = Partial<Record<Locale, ResourceLanguage>>;

export interface CreateI18nOptions {
  /** 各 app 的私有命名空间资源；与包内 `common` 合并（同名命名空间做深合并）。 */
  resources?: AppResources;
  /** 额外的命名空间列表；`common` 始终存在并作为默认命名空间。 */
  namespaces?: string[];
  /** 显式指定语言，跳过探测。 */
  lng?: Locale;
  /** 探测时的首选语言（如 `chrome.i18n.getUILanguage()`）；不传给 `navigator.languages`。 */
  preferred?: string | readonly string[] | null;
  /** 用来跨会话记住用户选择；不传 / 传 null 则每次按 preferred 重新探测。 */
  storage?: LocaleStorage | null;
  fallbackLng?: Locale;
}

const COMMON_NAMESPACE = "common";

const SHARED_RESOURCES: Record<Locale, ResourceLanguage> = {
  "zh-CN": { [COMMON_NAMESPACE]: zhCN },
  "en-US": { [COMMON_NAMESPACE]: enUS },
};

function isResourceNode(value: unknown): value is ResourceNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeNodes(base: ResourceNode, extra: ResourceNode): ResourceNode {
  const merged: ResourceNode = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const previous = merged[key];
    if (isResourceNode(value) && isResourceNode(previous)) {
      merged[key] = mergeNodes(previous, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/** 把嵌套资源压平成点分 key（配合 keySeparator: false，中文句子也能直接当 key）。 */
function flattenNode(node: ResourceNode, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out[full] = value;
    } else {
      Object.assign(out, flattenNode(value, full));
    }
  }
  return out;
}

function buildResources(app?: AppResources): Resource {
  const resources: Resource = {};
  for (const locale of Object.keys(SHARED_RESOURCES) as Locale[]) {
    const namespaces: ResourceLanguage = { ...SHARED_RESOURCES[locale] };
    const own = app?.[locale];
    if (own) {
      for (const [namespace, node] of Object.entries(own)) {
        const previous = namespaces[namespace];
        namespaces[namespace] = previous ? mergeNodes(previous, node) : node;
      }
    }
    const flat: ResourceLanguage = {};
    for (const [namespace, node] of Object.entries(namespaces)) {
      flat[namespace] = flattenNode(node);
    }
    resources[locale] = flat;
  }
  return resources;
}

/** 把当前语言同步到 `<html lang>`（无 DOM 环境静默跳过）。 */
function syncDocumentLang(locale: string): void {
  if (typeof document === "undefined") {
    return;
  }
  const resolved = normalizeLocale(locale) ?? DEFAULT_LOCALE;
  if (document.documentElement.lang !== resolved) {
    document.documentElement.lang = resolved;
  }
}

export function resolveInitialLocale(
  options: Pick<CreateI18nOptions, "lng" | "preferred" | "storage" | "fallbackLng"> = {},
): Locale {
  if (options.lng) {
    return options.lng;
  }
  return detectLocale({
    stored: options.storage?.get() ?? null,
    preferred: options.preferred ?? browserLanguages(),
    fallback: options.fallbackLng ?? DEFAULT_LOCALE,
  });
}

/** 把配置装进任意 i18next 实例（供 `@hdm/i18n/react` 复用，不额外引 React）。 */
export function initInstance(instance: I18n, options: CreateI18nOptions = {}): I18n {
  const namespaces = [
    COMMON_NAMESPACE,
    ...(options.namespaces ?? []).filter((name) => name !== COMMON_NAMESPACE),
  ];
  const lng = resolveInitialLocale(options);
  instance.on("languageChanged", syncDocumentLang);
  const config: InitOptions = {
    resources: buildResources(options.resources),
    lng,
    fallbackLng: options.fallbackLng ?? DEFAULT_LOCALE,
    defaultNS: COMMON_NAMESPACE,
    ns: namespaces,
    // 资源已压平成点分 key；关闭 key/ns 分隔符，中文句子可直接作为翻译 key。
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
    // 资源全部内联，初始化是同步的；不需要 Suspense 兜底。
    react: { useSuspense: false },
  };
  void instance.init(config);
  syncDocumentLang(lng);
  return instance;
}

/** 创建独立的 i18next 实例（不依赖 React）。 */
export function createI18n(options: CreateI18nOptions = {}): I18n {
  const instance = i18next.createInstance();
  return initInstance(instance, options);
}

/** 初始化 i18next 默认全局实例（不依赖 React，适合 service worker / content script）。 */
export function initI18n(options: CreateI18nOptions = {}): I18n {
  return initInstance(i18next, options);
}

export interface ChangeLocaleOptions {
  /** 传入则在切换后把新语言写入存储（web）；不传则只切 i18next。 */
  storage?: LocaleStorage | null;
}

/** 切换语言：更新 i18next、可选落存储、同步 `<html lang>`。 */
export async function changeLocale(
  instance: I18n,
  locale: Locale,
  options: ChangeLocaleOptions = {},
): Promise<void> {
  await instance.changeLanguage(locale);
  options.storage?.set(locale);
  syncDocumentLang(locale);
}

export type { I18n };
