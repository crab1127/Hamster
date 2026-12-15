import type { ResourceNode } from "@hdm/i18n";

const app: ResourceNode = {
  theme: {
    system: "跟随系统",
    light: "浅色",
    dark: "深色",
    toggleTitle: "主题：{{mode}}（点击切到「{{next}}」）",
    toggleAria: "主题：{{mode}}，点击切换",
    sidebar: "主题 · {{mode}}",
  },
  rail: {
    modulesAria: "应用模块",
    librariesAria: "资源库",
    commonAria: "通用模块",
    libraryAria: "素材 · {{name}}",
    collect: "采集器",
    tasks: "任务中心",
    browser: "浏览器",
    settings: "设置",
    current: "（当前）",
    disabledHint: "{{label}}（先建一个资源库）",
  },
  settings: {
    title: "设置",
    navAria: "设置分组",
    navGroup: "偏好设置",
    sections: {
      appearance: {
        label: "外观",
        description:
          "主题、素材页默认视图与排序。偏好跨库生效，保存在应用设置里。",
      },
      search: {
        label: "搜索",
        description:
          "素材语义检索的默认引擎，以及地址栏搜索引擎的增删改与默认选择。",
      },
      collect: {
        label: "采集默认",
        description:
          "解析链接时的默认画质与同时下载任务数；并发调整立即生效。",
      },
      scan: {
        label: "扫描策略",
        description:
          "默认导入方式、按源目录建文件夹与单文件大小上限；改动对下次扫描生效。",
      },
      analysis: {
        label: "后台分析",
        description:
          "缩略图/主色/向量/转写的开关、并发上限与转写偏好；改动即时生效，无需重启。",
      },
      libraries: {
        label: "资源库",
        description:
          "新建、导入、改名、移除登记与备份；默认库同时决定扩展截图与采集落点。",
      },
      watch: {
        label: "监控目录",
        description: "按库登记自动跟踪的文件夹；新增文件由 watcher 持续入库。",
      },
      notifications: {
        label: "通知",
        description: "扫描与分析失败的通知收件箱：标已读、全部已读与清理。",
      },
      about: {
        label: "关于",
        description: "服务端版本、开机自启、Agent MCP 与浏览器扩展安装指引。",
      },
      general: {
        label: "素材管理",
        description:
          "删除素材会进入侧栏「回收站」，可还原或彻底清除。更多整理策略见下。",
      },
      models: {
        label: "模型管理",
        description: "安装与启用本地模型；下载源可选国内镜像或官方。",
      },
      tools: {
        label: "外部工具",
        description: "ffmpeg 与 yt-dlp 不进安装包，用到时按需下载、可原地更新。",
      },
      import: {
        label: "导入过滤规则",
        description:
          "唯一的导入准入控制：没被这里排除的文件都会入库，命中的目录整棵跳过。",
      },
      duplicates: {
        label: "重复文件",
        description: "按完整哈希分组；默认只从库移除，勾选后才删磁盘文件。",
      },
    },
    appearance: {
      languageLabel: "语言",
      languageHint: "界面显示语言，切换后立即生效。",
      themeLabel: "主题",
      themeHint:
        "两档固定明暗，或跟随系统。侧栏底部的主题按钮与这里效果一致。",
      themes: {
        system: { label: "跟随系统", hint: "随系统明暗自动切换" },
        light: { label: "浅色", hint: "固定使用浅色主题" },
        dark: { label: "深色", hint: "固定使用深色主题" },
      },
      viewLabel: "素材页默认视图",
      viewHint:
        "只在链接没有指定 view 参数时生效；手动切换视图后仍以本次选择为准。",
      views: {
        grid: { label: "网格", hint: "等宽卡片整齐排列" },
        list: { label: "列表", hint: "一行一条，信息更密" },
        justified: { label: "自适应行", hint: "行高浮动、宽度铺满" },
        masonry: { label: "瀑布流", hint: "高度不一、错落排列" },
      },
      sortLabel: "素材页默认排序",
      sortHint:
        "新打开素材库时的排序方式。手动改过排序后，本次选择记录在链接里，不受此偏好影响。",
      sorts: {
        newest: "最近导入",
        oldest: "最早导入",
        nameAsc: "名称 A→Z",
        sizeDesc: "文件从大到小",
        durationDesc: "时长从长到短",
      },
      loadError: "读取偏好失败，当前显示的是内置默认值。",
    },
  },
  errors: {
    wrapper: "{{p0}}（{{p1}}）",
    detail: "{{p0}}：{{p1}}",
    ASSET_NOT_FOUND: "素材不存在",
    LIBRARY_NOT_FOUND: "资源库不存在",
    LIBRARY_UNAVAILABLE: "资源库不可用",
    TAG_NOT_FOUND: "标签不存在",
    SCAN_NOT_FOUND: "扫描任务不存在",
    BOARD_NOT_FOUND: "画板不存在",
    BOARD_NODE_NOT_FOUND: "画板节点不存在",
    INVALID_PATH: "路径不合法",
    INVALID_FILTER: "筛选条件不合法",
    INVALID_TAG_NAME: "标签名不合法",
    INVALID_REQUEST: "请求参数不合法",
    INVALID_SETTING: "设置项不合法",
    INVALID_URL: "链接不合法",
    UNSUPPORTED_TYPE: "不支持的媒体类型",
    FETCH_FAILED: "获取远程资源失败",
    FILE_TOO_LARGE: "文件超过大小上限",
    DUPLICATE_TAG: "标签已存在",
    DUPLICATE_WATCH_ROOT: "监控目录已存在",
    WATCH_ROOT_OVERLAP: "监控目录与已有目录重叠",
    ASSET_PATH_CONFLICT: "素材路径冲突",
    THUMBNAIL_NOT_READY: "缩略图尚未生成",
    UNSUPPORTED_FORMAT: "不支持的文件格式",
    FFMPEG_UNAVAILABLE: "ffmpeg 不可用",
    DATABASE_UNAVAILABLE: "数据库不可用",
    MODEL_NOT_READY: "模型尚未就绪",
    UPSTREAM_UNAVAILABLE: "上游服务不可用",
    TOOL_NOT_READY: "工具尚未就绪",
    DOWNLOAD_TASK_NOT_FOUND: "下载任务不存在",
    DOWNLOAD_TASK_STATE: "当前任务状态不支持该操作",
    RANGE_NOT_SATISFIABLE: "请求范围无效",
    SUBTITLE_NOT_FOUND: "字幕不存在",
    NOTIFICATION_NOT_FOUND: "通知不存在",
    NO_SOURCE_URL: "素材没有来源链接",
    SUBTITLE_FETCH_FAILED: "获取字幕失败",
    NOT_IMPLEMENTED: "该功能尚未实现",
    INTERNAL_ERROR: "服务端内部错误",
  },
};

export default app;
