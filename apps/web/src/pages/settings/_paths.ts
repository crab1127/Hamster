/** 设置模块路由与分组元数据。 */

export const SETTINGS_PATH = "/settings";

export const SETTINGS_GENERAL_SLUG = "general";
export const SETTINGS_APPEARANCE_SLUG = "appearance";
export const SETTINGS_SEARCH_SLUG = "search";
export const SETTINGS_COLLECT_SLUG = "collect";
export const SETTINGS_SCAN_SLUG = "scan";
export const SETTINGS_ANALYSIS_SLUG = "analysis";
export const SETTINGS_LIBRARIES_SLUG = "libraries";
export const SETTINGS_WATCH_SLUG = "watch";
export const SETTINGS_NOTIFICATIONS_SLUG = "notifications";
export const SETTINGS_ABOUT_SLUG = "about";
export const SETTINGS_MODELS_SLUG = "models";
export const SETTINGS_TOOLS_SLUG = "tools";
export const SETTINGS_IMPORT_SLUG = "import";
export const SETTINGS_DUPLICATES_SLUG = "duplicates";

/**
 * 左侧导航 + 右侧内容的单一事实源。
 *
 * 两栏布局：左栏由这组元数据生成导航，右栏是各自的子路由页面
 * （`settings/<slug>.tsx`，路由 `/settings/<slug>`）。
 * 新增分组 = 这里加一行 + settings 目录下加一个同名页面 + 在
 * `i18n/locales/<locale>/app.ts` 的 `settings.sections` 下补该 slug 的 label / description。
 */
export interface SettingsSection {
  slug: string;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { slug: SETTINGS_APPEARANCE_SLUG },
  { slug: SETTINGS_SEARCH_SLUG },
  { slug: SETTINGS_COLLECT_SLUG },
  { slug: SETTINGS_SCAN_SLUG },
  { slug: SETTINGS_ANALYSIS_SLUG },
  { slug: SETTINGS_LIBRARIES_SLUG },
  { slug: SETTINGS_WATCH_SLUG },
  { slug: SETTINGS_NOTIFICATIONS_SLUG },
  { slug: SETTINGS_ABOUT_SLUG },
  { slug: SETTINGS_GENERAL_SLUG },
  { slug: SETTINGS_MODELS_SLUG },
  { slug: SETTINGS_TOOLS_SLUG },
  { slug: SETTINGS_IMPORT_SLUG },
  { slug: SETTINGS_DUPLICATES_SLUG },
];

export const SETTINGS_DEFAULT_SLUG = SETTINGS_GENERAL_SLUG;

/** 从当前 pathname 解析分组 slug；未知值回落到默认分组。 */
export function resolveSettingsSection(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  const slug =
    segments[0] === SETTINGS_PATH.slice(1) ? (segments[1] ?? "") : "";
  return SETTINGS_SECTIONS.some((section) => section.slug === slug)
    ? slug
    : SETTINGS_DEFAULT_SLUG;
}

export const settingsSectionPath = (slug: string = SETTINGS_DEFAULT_SLUG) =>
  `${SETTINGS_PATH}/${slug}`;

export const settingsDuplicatesPath = () =>
  settingsSectionPath(SETTINGS_DUPLICATES_SLUG);
