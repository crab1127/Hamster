/**
 * 扩展的三个入口（侧栏 / service worker / content script）共享的运行时地址。
 *
 * 服务端地址不是写死的：桌面版从 18321 起、被占用就 +1（服务端 `EMBEDDED_PORT_START`
 * / `EMBEDDED_PORT_ATTEMPTS`，迭代 20 / D-066），扩展只能按同一区间探测。
 *
 * 构建期可用 `VITE_API_BASE_URL` 覆盖：
 * - 填本机地址 → 它排第一，后面仍接 18321–18331（端口漂移时照样连得上）；
 * - 填远程地址 → 只认这一个，不做本机探测（远程部署没有端口扫描的理由）。
 *
 * 区间本身也能改（`VITE_API_PORT_START` / `VITE_API_PORT_ATTEMPTS`）：服务端若部署在
 * 非默认区间，扩展必须同步，否则永远探测不到。**manifest.config.ts 读同一对变量**。
 * manifest 的 host_permissions 从同一份候选推导，不会出现“能算地址但没权限”。
 */
function readInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value?.trim() ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : fallback;
}

const PORT_START = readInt(import.meta.env.VITE_API_PORT_START, 18321);

/** 默认必须与服务端 `EMBEDDED_PORT_ATTEMPTS`（11）一致，任何一边改了都要同步。 */
const PORT_ATTEMPTS = readInt(import.meta.env.VITE_API_PORT_ATTEMPTS, 11);

function normalize(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/\/+$/, "") : null;
}

function isLoopback(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  } catch {
    return false;
  }
}

const explicit = normalize(import.meta.env.VITE_API_BASE_URL);

/**
 * 桌面版可能占用的全部地址。
 *
 * 一律写 `127.0.0.1`：服务端只监听回环，而本机的 `localhost` 可能先解析到 `::1`
 * 命中别的服务（项目里踩过）。
 */
const LOOPBACK_CANDIDATES = Array.from(
  { length: PORT_ATTEMPTS },
  (_, index) => `http://127.0.0.1:${PORT_START + index}`,
);

/** 探活候选地址，第一个是首选。 */
export const API_CANDIDATES: readonly string[] =
  explicit === null
    ? LOOPBACK_CANDIDATES
    : isLoopback(explicit)
      ? [explicit, ...LOOPBACK_CANDIDATES.filter((url) => url !== explicit)]
      : [explicit];

/** 首选地址：只用于文案「按理该在哪」，真正连上的以探测结果为准。 */
export const API_BASE_URL = API_CANDIDATES[0];

export const WEB_BASE_URL = normalize(import.meta.env.VITE_WEB_BASE_URL) ?? "http://127.0.0.1:5173";

/** 服务端健康检查路径（`crates/api-contract/src/paths.rs` 的 `HEALTH_PATH`）。 */
export const HEALTH_PATH = "/api/health";

/** 远程图片导入（迭代 20 / D-065），与契约 `IMPORT_URL_PATH` 一致。 */
export const IMPORT_URL_PATH = "/api/import/url";

/** 采集任务（迭代 18 / D-061），与契约 `COLLECT_TASKS_PATH` 一致。 */
export const COLLECT_TASKS_PATH = "/api/collect/tasks";

/** 链接解析（迭代 23 / D-079），与契约 `COLLECT_PROBE_PATH` 一致。 */
export const COLLECT_PROBE_PATH = "/api/collect/probe";

/** 网页素材：收藏链接（迭代 23 / D-074），与契约 `ASSET_LINKS_PATH` 一致。 */
export const ASSET_LINKS_PATH = "/api/assets/links";

/** 网页素材：保存选中文本，与契约 `ASSET_TEXTS_PATH` 一致。 */
export const ASSET_TEXTS_PATH = "/api/assets/texts";

/** 网页剪藏：正文 markdown + 图片落地（迭代 24），与契约 `ASSET_CLIPS_PATH` 一致。 */
export const ASSET_CLIPS_PATH = "/api/assets/clips";

/** 网页截图：PNG 走请求体，元信息（页面地址 / 标题 / 整页还是区域）走 query（迭代 25）。 */
export const ASSET_SCREENSHOTS_PATH = "/api/assets/screenshots";

/**
 * 单次探活的超时。
 *
 * 本机没启动是「立刻」被拒的，1.5s 只兜防火墙丢包这种极端情况；
 * 但要串起 11 个候选，单个不能等太久。
 */
export const HEALTH_TIMEOUT_MS = 1_500;

/**
 * 入库请求的超时：服务端是**同步**下载远程图片再解析魔数，慢站可能要几十秒。
 * 不能复用探活的 1.5s；给用户足够时间但别无限等（浏览器 fetch 本身没有默认超时）。
 */
export const IMPORT_TIMEOUT_MS = 45_000;

/** 采集任务的创建 / 列表是纯 DB 操作，很快。 */
export const API_TIMEOUT_MS = 10_000;

/**
 * 解析链接的超时：服务端要跑一次 `yt-dlp -J`（访问上游站点 + 解析清单），
 * 慢站 / 大会员视频经常十几秒。服务端自己的上限是 30s，这里留一点余量，
 * 免得扩展先超时、而服务端其实马上就要成功了。
 */
export const PROBE_TIMEOUT_MS = 40_000;
