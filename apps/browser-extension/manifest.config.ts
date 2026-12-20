import { defineManifest } from "@crxjs/vite-plugin";

/**
 * 扩展要访问的本地上游服务。
 * - API：Rust 服务端。桌面版从 18321 起、被占用就 +1（服务端 D-066），
 *   扩展要探测整段区间，所以 `host_permissions` 必须把 18321–18331 全写上——
 *   少一个端口，那个端口上跑着的服务端就会被 CORS 拦住，表现为“明明开着却显示未启动”。
 * - WEB_BASE_URL：前端素材库（`pnpm dev:web`，默认 127.0.0.1:5173）
 * - 站点：网络嗅探（`webRequest`，批次 4）要观察**所有网站**的响应头，否则只能看到本机请求。
 *
 * 编译期可用同名环境变量覆盖，`host_permissions` 会跟着变。
 */
const DEFAULT_PORT_START = 18321;
const DEFAULT_PORT_ATTEMPTS = 11; // 与服务端 EMBEDDED_PORT_ATTEMPTS、src/shared/config.ts 一致

/** `webRequest` 只能观察 match 到的站点；内容脚本已经覆盖 http/https，这里保持一致。 */
const SITE_HOSTS = ["http://*/*", "https://*/*"];

function readInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value?.trim() ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : fallback;
}

const API_PORT_START = readInt(process.env.VITE_API_PORT_START, DEFAULT_PORT_START);
const API_PORT_ATTEMPTS = readInt(process.env.VITE_API_PORT_ATTEMPTS, DEFAULT_PORT_ATTEMPTS);
const API_BASE_URL = process.env.VITE_API_BASE_URL;
const WEB_BASE_URL = process.env.VITE_WEB_BASE_URL ?? "http://127.0.0.1:5173";

function originOf(url: string): string {
  try {
    const { origin } = new URL(url);
    return `${origin}/*`;
  } catch {
    throw new Error(`[manifest] 非法的 URL：${url}`);
  }
}

const PORT_RANGE_ORIGINS = Array.from(
  { length: API_PORT_ATTEMPTS },
  (_, index) => `http://127.0.0.1:${API_PORT_START + index}/*`,
);

const LOCAL_ORIGINS = [
  ...new Set([
    ...PORT_RANGE_ORIGINS,
    ...(API_BASE_URL ? [originOf(API_BASE_URL)] : []),
    originOf(WEB_BASE_URL),
  ]),
];

export default defineManifest({
  manifest_version: 3,
  // 使用 `_locales` 时 Chrome 强制要求声明 default_locale；未支持的语言回落到中文文案。
  default_locale: "zh_CN",
  // 浏览器 UI（扩展名 / 商店描述 / 图标悬停标题）的语言由 Chrome 根据 _locales 自动选择，
  // 与侧栏运行时 i18next 的浏览器语言探测相互独立、结果一致。
  name: "__MSG_extName__",
  short_name: "__MSG_extShortName__",
  version: "0.1.0",
  description: "__MSG_extDescription__",

  icons: {
    16: "icons/icon16.png",
    32: "icons/icon32.png",
    48: "icons/icon48.png",
    128: "icons/icon128.png",
  },

  // 不挂 `default_popup`：点图标直接开侧栏（`sidePanel.setPanelBehavior` 在后台里设，D-075）。
  // 一旦写了 `default_popup`，Chrome 会把点击改成弹浮层，`onClicked` 与 `openPanelOnActionClick` 都会失效。
  action: {
    default_title: "__MSG_actionTitle__",
    default_icon: {
      16: "icons/icon16.png",
      32: "icons/icon32.png",
      48: "icons/icon48.png",
      128: "icons/icon128.png",
    },
  },

  background: {
    service_worker: "src/background/index.ts",
    type: "module",
  },

  // 唯一入口：浏览器侧边栏。图标点击由后台的 `openPanelOnActionClick` 接管。
  side_panel: {
    default_path: "src/sidepanel/index.html",
  },

  // 内容脚本分工（D-074）：
  // - `index` 在 `document_idle` 扫 DOM，只跑顶层框架（iframe 里的广告图不占列表）；
  // - `quick-add` 独立入口、`all_frames: true`：网页媒体 hover 快捷添加按钮，
  //   iframe 里的播放器 / 图片也要有按钮，所以全帧注入；
  // - `collector` 在 `document_start` 就开始攒 `performance` 条目并上报，**全帧**都要跑，
  //   否则把播放器放进 iframe 的站（YouTube / Vimeo 这类）视频音频一条都嗅不到。
  content_scripts: [
    {
      matches: ["http://*/*", "https://*/*"],
      js: ["src/content/index.ts"],
      run_at: "document_idle",
      all_frames: false,
    },
    {
      matches: ["http://*/*", "https://*/*"],
      js: ["src/content/quick-add.ts"],
      run_at: "document_idle",
      all_frames: true,
    },
    {
      matches: ["http://*/*", "https://*/*"],
      js: ["src/content/collector.ts"],
      run_at: "document_start",
      all_frames: true,
    },
  ],

  // activeTab + tabs：读当前标签页的 url/title、给内容脚本发消息；storage：记住服务端地址、网络嗅探快照与最近入库；
  // scripting：后续按需注入；sidePanel：主入口；webRequest：观察响应头（只观察，不能阻断）；
  // cookies：webRequest 缓存没命中时按 URL 直接读 Cookie 罐兜底（也覆盖 HttpOnly）；
  // alarms：service worker 被回收后定时唤醒，继续回写后台建出的任务状态；
  // contextMenus：右键「收藏到 MediaForge」（批次 5）。
  permissions: [
    "storage",
    "activeTab",
    "tabs",
    "scripting",
    "sidePanel",
    "webRequest",
    "cookies",
    "alarms",
    "contextMenus",
  ],
  host_permissions: [...LOCAL_ORIGINS, ...SITE_HOSTS],

  minimum_chrome_version: "116",
});
