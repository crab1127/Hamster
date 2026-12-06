import { defineManifest } from "@crxjs/vite-plugin";

/**
 * 扩展要访问的本地上游服务。
 * - API：Rust 服务端。桌面版从 3000 起、被占用就 +1（服务端 D-066），
 *   扩展要探测整段区间，所以 `host_permissions` 必须把 3000–3010 全写上——
 *   少一个端口，那个端口上跑着的服务端就会被 CORS 拦住，表现为“明明开着却显示未启动”。
 * - WEB_BASE_URL：前端素材库（`pnpm dev:web`，默认 127.0.0.1:5173）
 * - 站点：网络嗅探（`webRequest`，批次 4）要观察**所有网站**的响应头，否则只能看到本机请求。
 *
 * 编译期可用同名环境变量覆盖，`host_permissions` 会跟着变。
 */
const DEFAULT_PORT_START = 3000;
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
  name: "MediaForge 素材助手",
  short_name: "MediaForge",
  version: "0.1.0",
  description: "浏览网页时把看到的图片、视频一键收进本地 MediaForge 素材库。",

  icons: {
    16: "icons/icon16.png",
    32: "icons/icon32.png",
    48: "icons/icon48.png",
    128: "icons/icon128.png",
  },

  action: {
    default_title: "MediaForge 素材助手",
    default_popup: "src/popup/index.html",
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

  // 主入口是侧栏（浏览器侧边），popup 只做连接状态与快捷入口。
  side_panel: {
    default_path: "src/sidepanel/index.html",
  },

  content_scripts: [
    {
      matches: ["http://*/*", "https://*/*"],
      js: ["src/content/index.ts"],
      run_at: "document_idle",
      all_frames: false,
    },
  ],

  // activeTab + tabs：读当前标签页的 url/title、给内容脚本发消息；storage：记住服务端地址、网络嗅探快照与最近入库；
  // scripting：后续按需注入；sidePanel：主入口；webRequest：观察响应头（只观察，不能阻断）；
  // contextMenus：右键「收藏到 MediaForge」（批次 5）。
  permissions: [
    "storage",
    "activeTab",
    "tabs",
    "scripting",
    "sidePanel",
    "webRequest",
    "contextMenus",
  ],
  host_permissions: [...LOCAL_ORIGINS, ...SITE_HOSTS],

  minimum_chrome_version: "116",
});
