/**
 * 支持的语言、语言探测与本地存储。
 *
 * 只做纯逻辑；不依赖 React、不依赖 i18next 实例，方便 service worker /
 * content script 这类没有 DOM 的环境复用。
 */

export const LOCALES = ["zh-CN", "en-US"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "zh-CN";

/** localStorage 键名；与主题的 `hdm.theme` 保持同一命名空间。 */
export const LOCALE_STORAGE_KEY = "hdm.locale";

/** 语言选项里展示的名称：各用其自身语言书写，不随当前语言翻译。 */
export const LOCALE_NAMES: Record<Locale, string> = {
  "zh-CN": "简体中文",
  "en-US": "English",
};

export interface LocaleStorage {
  get(): string | null;
  set(value: string): void;
}

/**
 * 把任意 BCP 47 / 带下划线的语言标签归一化到受支持的语言。
 * 例如 `zh`、`zh-TW`、`zh_CN` → `zh-CN`；`en`、`en_GB` → `en-US`。
 * 不支持的语言返回 null，由调用方决定回退。
 */
export function normalizeLocale(raw?: string | null): Locale | null {
  if (!raw) {
    return null;
  }
  const value = raw.trim().toLowerCase().replace(/_/g, "-");
  if (value === "zh" || value.startsWith("zh-")) {
    return "zh-CN";
  }
  if (value === "en" || value.startsWith("en-")) {
    return "en-US";
  }
  return null;
}

/** 按优先级从候选列表中挑第一个受支持的语言。 */
export function matchLocale(
  candidates: string | readonly string[] | null | undefined,
): Locale | null {
  if (!candidates) {
    return null;
  }
  const list = typeof candidates === "string" ? [candidates] : candidates;
  for (const candidate of list) {
    const locale = normalizeLocale(candidate);
    if (locale) {
      return locale;
    }
  }
  return null;
}

/** 浏览器语言列表（`navigator.languages` 优先，含用户偏好顺序）。 */
export function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") {
    return [];
  }
  if (navigator.languages && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

export interface DetectLocaleOptions {
  /** 已持久化的用户选择，优先级最高。 */
  stored?: string | null;
  /** 探测来源（如 chrome.i18n.getUILanguage() 或 navigator.languages）。 */
  preferred?: string | readonly string[] | null;
  fallback?: Locale;
}

/** 语言探测：已存储的选择 → preferred → fallback（默认 zh-CN）。 */
export function detectLocale(options: DetectLocaleOptions = {}): Locale {
  return (
    normalizeLocale(options.stored) ??
    matchLocale(options.preferred) ??
    options.fallback ??
    DEFAULT_LOCALE
  );
}

/** localStorage 适配器；隐私模式 / 无 DOM 环境下读写失败不抛错。 */
export function createLocaleStorage(key: string = LOCALE_STORAGE_KEY): LocaleStorage {
  return {
    get() {
      try {
        return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(value) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(key, value);
        }
      } catch {
        /* 存不下就只在本次会话生效 */
      }
    },
  };
}
