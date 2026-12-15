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
 * 新增分组 = 这里加一行 + settings 目录下加一个同名页面。
 */
export interface SettingsSection {
  slug: string;
  label: string;
  /** 右侧内容区顶部的说明。 */
  description: string;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    slug: SETTINGS_APPEARANCE_SLUG,
    label: "外观",
    description: "主题、素材页默认视图与排序。偏好跨库生效，保存在应用设置里。",
  },
  {
    slug: SETTINGS_SEARCH_SLUG,
    label: "搜索",
    description: "素材语义检索的默认引擎，以及地址栏搜索引擎的增删改与默认选择。",
  },
  {
    slug: SETTINGS_COLLECT_SLUG,
    label: "采集默认",
    description: "解析链接时的默认画质与同时下载任务数；并发调整立即生效。",
  },
  {
    slug: SETTINGS_SCAN_SLUG,
    label: "扫描策略",
    description: "默认导入方式、按源目录建文件夹与单文件大小上限；改动对下次扫描生效。",
  },
  {
    slug: SETTINGS_ANALYSIS_SLUG,
    label: "后台分析",
    description: "缩略图/主色/向量/转写的开关、并发上限与转写偏好；改动即时生效，无需重启。",
  },
  {
    slug: SETTINGS_LIBRARIES_SLUG,
    label: "资源库",
    description: "新建、导入、改名、移除登记与备份；默认库同时决定扩展截图与采集落点。",
  },
  {
    slug: SETTINGS_WATCH_SLUG,
    label: "监控目录",
    description: "按库登记自动跟踪的文件夹；新增文件由 watcher 持续入库。",
  },
  {
    slug: SETTINGS_NOTIFICATIONS_SLUG,
    label: "通知",
    description: "扫描与分析失败的通知收件箱：标已读、全部已读与清理。",
  },
  {
    slug: SETTINGS_ABOUT_SLUG,
    label: "关于",
    description: "服务端版本、开机自启、Agent MCP 与浏览器扩展安装指引。",
  },
  {
    slug: SETTINGS_GENERAL_SLUG,
    label: "素材管理",
    description: "删除素材会进入侧栏「回收站」，可还原或彻底清除。更多整理策略见下。",
  },
  {
    slug: SETTINGS_MODELS_SLUG,
    label: "模型管理",
    description: "安装与启用本地模型；下载源可选国内镜像或官方。",
  },
  {
    slug: SETTINGS_TOOLS_SLUG,
    label: "外部工具",
    description: "ffmpeg 与 yt-dlp 不进安装包，用到时按需下载、可原地更新。",
  },
  {
    slug: SETTINGS_IMPORT_SLUG,
    label: "导入过滤规则",
    description: "唯一的导入准入控制：没被这里排除的文件都会入库，命中的目录整棵跳过。",
  },
  {
    slug: SETTINGS_DUPLICATES_SLUG,
    label: "重复文件",
    description: "按完整哈希分组；默认只从库移除，勾选后才删磁盘文件。",
  },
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
