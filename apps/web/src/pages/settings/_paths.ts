/** 设置模块路由、页内锚点与分组元数据。 */

export const SETTINGS_PATH = "/settings";

export const SETTINGS_GENERAL_HASH = "general";
export const SETTINGS_APPEARANCE_HASH = "appearance";
export const SETTINGS_SEARCH_HASH = "search";
export const SETTINGS_COLLECT_HASH = "collect";
export const SETTINGS_SCAN_HASH = "scan";
export const SETTINGS_ANALYSIS_HASH = "analysis";
export const SETTINGS_LIBRARIES_HASH = "libraries";
export const SETTINGS_WATCH_HASH = "watch";
export const SETTINGS_NOTIFICATIONS_HASH = "notifications";
export const SETTINGS_ABOUT_HASH = "about";
export const SETTINGS_MODELS_HASH = "models";
export const SETTINGS_TOOLS_HASH = "tools";
export const SETTINGS_IMPORT_HASH = "import";
export const SETTINGS_DUPLICATES_HASH = "duplicates";

/**
 * 左侧导航 + 右侧内容的单一事实源。
 *
 * 两栏布局：左栏由这组元数据生成导航，右栏按当前 hash 渲染对应分组。
 * 新增分组 = 这里加一行 + SettingsView 里加一个渲染分支。
 */
export interface SettingsSection {
  hash: string;
  label: string;
  /** 右侧内容区顶部的说明。 */
  description: string;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    hash: SETTINGS_APPEARANCE_HASH,
    label: "外观",
    description: "主题、素材页默认视图与排序。偏好跨库生效，保存在应用设置里。",
  },
  {
    hash: SETTINGS_SEARCH_HASH,
    label: "搜索",
    description: "素材语义检索的默认引擎，以及地址栏搜索引擎的增删改与默认选择。",
  },
  {
    hash: SETTINGS_COLLECT_HASH,
    label: "采集默认",
    description: "解析链接时的默认画质与同时下载任务数；并发调整立即生效。",
  },
  {
    hash: SETTINGS_SCAN_HASH,
    label: "扫描策略",
    description: "默认导入方式、按源目录建文件夹与单文件大小上限；改动对下次扫描生效。",
  },
  {
    hash: SETTINGS_ANALYSIS_HASH,
    label: "后台分析",
    description: "缩略图/主色/向量/转写的开关、并发上限与转写偏好；改动即时生效，无需重启。",
  },
  {
    hash: SETTINGS_LIBRARIES_HASH,
    label: "资源库",
    description: "新建、导入、改名、移除登记与备份；默认库同时决定扩展截图与采集落点。",
  },
  {
    hash: SETTINGS_WATCH_HASH,
    label: "监控目录",
    description: "按库登记自动跟踪的文件夹；新增文件由 watcher 持续入库。",
  },
  {
    hash: SETTINGS_NOTIFICATIONS_HASH,
    label: "通知",
    description: "扫描与分析失败的通知收件箱：标已读、全部已读与清理。",
  },
  {
    hash: SETTINGS_ABOUT_HASH,
    label: "关于",
    description: "服务端版本、连接状态与运行模式。",
  },
  {
    hash: SETTINGS_GENERAL_HASH,
    label: "素材管理",
    description: "删除素材会进入侧栏「回收站」，可还原或彻底清除。更多整理策略见下。",
  },
  {
    hash: SETTINGS_MODELS_HASH,
    label: "模型管理",
    description: "安装与启用本地模型；下载源可选国内镜像或官方。",
  },
  {
    hash: SETTINGS_TOOLS_HASH,
    label: "外部工具",
    description: "ffmpeg 与 yt-dlp 不进安装包，用到时按需下载、可原地更新。",
  },
  {
    hash: SETTINGS_IMPORT_HASH,
    label: "导入过滤规则",
    description: "唯一的导入准入控制：没被这里排除的文件都会入库，命中的目录整棵跳过。",
  },
  {
    hash: SETTINGS_DUPLICATES_HASH,
    label: "重复文件",
    description: "按完整哈希分组；默认只从库移除，勾选后才删磁盘文件。",
  },
];

export const SETTINGS_DEFAULT_HASH = SETTINGS_GENERAL_HASH;

/** 当前 hash 是否是一个已知分组；未知值回落到默认分组。 */
export function resolveSettingsHash(hash: string): string {
  const plain = hash.replace(/^#/, "");
  return SETTINGS_SECTIONS.some((section) => section.hash === plain)
    ? plain
    : SETTINGS_DEFAULT_HASH;
}

export const settingsPath = (hash: string = SETTINGS_DEFAULT_HASH) =>
  `${SETTINGS_PATH}#${hash}`;

export const settingsDuplicatesPath = () => settingsPath(SETTINGS_DUPLICATES_HASH);
