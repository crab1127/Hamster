import { MESSAGE } from "./messages";
import type {
  ApiReply,
  CollectCreateReply,
  CollectCreateRequest,
  CollectListReply,
  CollectTaskView,
  HealthReply,
  ImportReply,
  ImportUrlRequest,
  ImportUrlResult,
  NetworkReply,
  RecentItem,
  RecentReply,
  SniffReply,
} from "./messages";

/**
 * 扩展页面（popup / 侧栏）与后台、内容脚本之间的调用封装。
 *
 * 这些页面都不能跨源直连 127.0.0.1（没有 host_permissions），探活与所有入库请求
 * 统一走 service worker（D-064 / D-071）。
 */

export async function requestHealth(force = false): Promise<HealthReply> {
  try {
    return (await chrome.runtime.sendMessage({ type: MESSAGE.health, force })) as HealthReply;
  } catch (error) {
    return { ok: false, error: errorText(error), tried: [] };
  }
}

/** 把探过的地址压成端口区间，避免在窄侧栏里列出 11 个 URL。 */
export function describeTriedPorts(tried: string[]): string {
  const ports = tried
    .map((url) => {
      try {
        return new URL(url).port;
      } catch {
        return "";
      }
    })
    .filter(Boolean);

  if (ports.length === 0) {
    return "";
  }
  return ports.length === 1 ? ports[0] : `${ports[0]}–${ports[ports.length - 1]}`;
}

/** 内容脚本还没注入（页面正在加载 / 是浏览器内部页）时 Chrome 抛的两种说法。 */
const NO_RECEIVER = /Receiving end does not exist|Could not establish connection/i;
const PORT_CLOSED = /message port closed|message channel closed/i;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeSendError(error: unknown): string {
  const message = errorText(error);
  if (NO_RECEIVER.test(message)) {
    return "当前页面没有可用的内容脚本（浏览器内部页、扩展商店或 PDF 预览不支持嗅探）";
  }
  if (PORT_CLOSED.test(message)) {
    return "页面脚本没有响应（可能正在跳转），点刷新重试";
  }
  return message;
}

/**
 * 让内容脚本嗅探当前页。
 *
 * 标签页刚加载完时内容脚本可能还没注入（`document_idle`），这里对「找不到接收方」
 * 只重试一次：重试太多会在真正不支持的页面上白等 1 秒。
 */
export async function requestSniff(tabId: number): Promise<SniffReply> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return (await chrome.tabs.sendMessage(tabId, { type: MESSAGE.sniff })) as SniffReply;
    } catch (error) {
      lastError = error;
      if (attempt === 0 && NO_RECEIVER.test(errorText(error))) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      break;
    }
  }

  return { ok: false, error: describeSendError(lastError) };
}

/**
 * 取这个标签页的网络嗅探结果。
 *
 * 走 service worker（只有它有 `webRequest` 与站点权限），侧栏自己观察不到任何请求。
 * 拿不到就返回空快照而不是报错：网络这一路是「补充」，挂掉不该让整个列表变错误态。
 */
export async function requestNetwork(tabId: number): Promise<NetworkReply> {
  try {
    return (await chrome.runtime.sendMessage({
      type: MESSAGE.network,
      tabId,
    })) as NetworkReply;
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

/**
 * 往后台发一条「要调服务端」的消息，并把传输层异常也折成 `ApiReply`。
 *
 * service worker 被回收时 `sendMessage` 可能抛「Receiving end does not exist」——
 * 这属于可重试的软失败，但队列里已经有状态机兜底，这里统一成 NETWORK 原因即可。
 */
async function callBackend<T>(message: Record<string, unknown>): Promise<ApiReply<T>> {
  try {
    return (await chrome.runtime.sendMessage(message)) as ApiReply<T>;
  } catch (error) {
    return {
      ok: false,
      code: "NETWORK",
      message: describeSendError(error),
      status: null,
    };
  }
}

/** 导入单张图片到本机库（同步等服务端下载完）。 */
export function requestImport(request: ImportUrlRequest, requestUrl?: string): Promise<ImportReply> {
  return callBackend<ImportUrlResult>({
    type: MESSAGE.importUrl,
    import: request,
    requestUrl,
  });
}

/** 把整页 / 直链交给 yt-dlp 建采集任务。 */
export function requestCollectCreate(request: CollectCreateRequest): Promise<CollectCreateReply> {
  return callBackend<CollectTaskView>({ type: MESSAGE.collectCreate, collect: request });
}

/** 拉取采集任务列表（用于按 id 找进度）。 */
export function requestCollectList(): Promise<CollectListReply> {
  return callBackend<CollectTaskView[]>({ type: MESSAGE.collectList });
}

/** popup 的「最近入库」记录（后台维护在 chrome.storage.local）。 */
export function requestRecent(): Promise<RecentReply> {
  return callBackend<RecentItem[]>({ type: MESSAGE.recent });
}

/** 侧栏批量入库完成后追加一条「最近入库」（失败不重试，不阻塞队列）。 */
export function pushRecentItem(item: RecentItem): void {
  void chrome.runtime.sendMessage({ type: MESSAGE.recentPush, recentItem: item }).catch(() => {
    // worker 被回收时可能没人接，忽略：recent 只是反馈。
  });
}
