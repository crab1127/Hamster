import { MESSAGE } from "./messages";
import { t } from "@/i18n/core";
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
  ProbeReply,
  ProbeRequest,
  ProbeResponse,
  RecentItem,
  RecentReply,
  SniffReply,
} from "./messages";

/**
 * 扩展页面（侧栏）与后台、内容脚本之间的调用封装。
 *
 * 这些页面都不能跨源直连 127.0.0.1（没有 host_permissions），探活与所有入库请求
 * 统一走 service worker（D-064 / D-071）。
 */

/**
 * `sendMessage` 的回包可能根本不是 DTO。
 *
 * Chrome 的两种「没人接」行为不一样：**完全找不到接收方**会 reject（`Receiving end does not exist`），
 * 而**监听器在、但没人调 `sendResponse`** 时 Promise 会 **resolve(undefined)**。
 * 扩展在 `chrome://extensions` 重载之后，页面里留着上一个扩展实例的内容脚本就属于后者：
 * 消息投过去没人回，`await` 拿到 `undefined`，随后 `reply.ok` 抛 TypeError —— 整个
 * `.then` 回调崩掉、`setSnapshot` 一次都没跑，侧栏就永远是骨架屏（实测踩到）。
 */
function isReply(value: unknown): value is { ok: boolean } {
  return typeof value === "object" && value !== null && typeof (value as { ok?: unknown }).ok === "boolean";
}

export async function requestHealth(force = false): Promise<HealthReply> {
  try {
    const reply = await chrome.runtime.sendMessage({ type: MESSAGE.health, force });
    if (!isReply(reply)) {
      return { ok: false, error: t("client.noBackgroundReply"), tried: [] };
    }
    return reply as HealthReply;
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
    return t("client.noReceiver");
  }
  if (PORT_CLOSED.test(message)) {
    return t("client.portClosed");
  }
  return message;
}

/**
 * 给消息请求配一个截止时间。
 *
 * `chrome.tabs.sendMessage` / `chrome.runtime.sendMessage` 在「接收方存在但就是不回包」时
 * **既不 resolve 也不 reject**，端口会一直挂着——典型场景是扩展刚在 `chrome://extensions`
 * 里重载过，页面里还是上一个扩展实例的内容脚本：监听器已经废掉，但端口没关。
 * 侧栏原来全靠 promise 决定状态，于是永远停在骨架屏（实测就是这个现象）。
 * 这里统一兜一层超时，把「永远等」变成能展示、能重试的错误。
 *
 * 先给原 promise 挂一个空 catch：竞速输掉之后它可能才 reject，否则会变成未处理的拒绝。
 */
function withTimeout<T>(task: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  void task.catch(() => {});
  return Promise.race([
    task,
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(fallback()), ms);
    }),
  ]);
}

/** 页面脚本正常应答是毫秒级；2.5s 还没回就说明那一路已经死了，没必要再等。 */
const SNIFF_TIMEOUT_MS = 2_500;
const NETWORK_TIMEOUT_MS = 2_500;

/**
 * 让内容脚本嗅探当前页。
 *
 * 标签页刚加载完时内容脚本可能还没注入（`document_idle`），这里对「找不到接收方」
 * 只重试一次：重试太多会在真正不支持的页面上白等 1 秒。
 */
export async function requestSniff(tabId: number): Promise<SniffReply> {
  const task = (async (): Promise<SniffReply> => {
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const reply = await chrome.tabs.sendMessage(tabId, { type: MESSAGE.sniff });
        if (isReply(reply)) {
          return reply as SniffReply;
        }
        // 监听器在但没人回包：等于这一页的脚本已经死了，刷新页面才能恢复。
        const NO_REPLY = "__MEDIAFORGE_NO_REPLY__";
        lastError = new Error(NO_REPLY);
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          continue;
        }
        break;
      } catch (error) {
        lastError = error;
        if (attempt === 0 && NO_RECEIVER.test(errorText(error))) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          continue;
        }
        break;
      }
    }

    const message = errorText(lastError);
    if (message === "__MEDIAFORGE_NO_REPLY__") {
      return {
        ok: false,
        error: t("client.noScriptReply"),
      };
    }
    return { ok: false, error: describeSendError(lastError) };
  })();

  return withTimeout(task, SNIFF_TIMEOUT_MS, () => ({
    ok: false,
    error: t("client.noScriptResponse"),
  }));
}

/**
 * 取这个标签页的网络嗅探结果。
 *
 * 走 service worker（只有它有 `webRequest` 与站点权限），侧栏自己观察不到任何请求。
 * 拿不到就返回空快照而不是报错：网络这一路是「补充」，挂掉不该让整个列表变错误态。
 */
export async function requestNetwork(tabId: number): Promise<NetworkReply> {
  const task = (async (): Promise<NetworkReply> => {
    try {
      const reply = await chrome.runtime.sendMessage({
        type: MESSAGE.network,
        tabId,
      });
      if (!isReply(reply)) {
        return { ok: false, error: t("client.noBackgroundReply") };
      }
      return reply as NetworkReply;
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  })();

  return withTimeout(task, NETWORK_TIMEOUT_MS, () => ({
    ok: false,
    error: t("client.noBackgroundResponse"),
  }));
}

/**
 * 往后台发一条「要调服务端」的消息，并把传输层异常也折成 `ApiReply`。
 *
 * service worker 被回收时 `sendMessage` 可能抛「Receiving end does not exist」——
 * 这属于可重试的软失败，但队列里已经有状态机兜底，这里统一成 NETWORK 原因即可。
 */
async function callBackend<T>(message: Record<string, unknown>): Promise<ApiReply<T>> {
  try {
    const reply = await chrome.runtime.sendMessage(message);
    // 同上：没有回包时 `sendMessage` 给的是 `undefined`，不能直接当 `ApiReply` 用。
    if (!isReply(reply)) {
      return { ok: false, code: "NETWORK", message: t("client.emptyBackendReply"), status: null };
    }
    return reply as ApiReply<T>;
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

/**
 * 按类型与选择信息建采集任务（direct / ytdlp / gallery_dl / torrent / screenshot）。
 *
 * `requestUrl` 是浏览器实际加载该资源的地址（DOM 原图与页面上加载的缩略图不同时），
 * 后台据它查原站请求头（Cookie / Referer）。截图任务用不到。
 * `recentItem` 可选：带上后由后台在任务终态时回写「最近入库」（hover 快捷添加用）。
 */
export function requestCollectCreate(
  request: CollectCreateRequest,
  requestUrl?: string,
  recentItem?: RecentItem,
): Promise<CollectCreateReply> {
  return callBackend<CollectTaskView>({
    type: MESSAGE.collectCreate,
    collect: request,
    ...(requestUrl ? { requestUrl } : {}),
    ...(recentItem ? { recentItem } : {}),
  });
}

/** 拉取采集任务列表（用于按 id 找进度）。 */
export function requestCollectList(): Promise<CollectListReply> {
  return callBackend<CollectTaskView[]>({ type: MESSAGE.collectList });
}

/**
 * 解析一个链接（拖进侧栏 / 粘贴 / 当前页地址）。
 *
 * 走 service worker：解析要跑 yt-dlp，只有后台能连服务端，而且原站请求头
 * （Referer / Cookie）本来就只在 worker 内存里。**不加 `withTimeout`**：
 * 服务端跑一次 `-J` 十几秒很正常，扩展侧的超时在 `background/api.ts` 里按 40s 设，
 * 这里再套一个 2.5s 会把正常的解析全掐死。
 */
export function requestProbe(request: ProbeRequest): Promise<ProbeReply> {
  return callBackend<ProbeResponse>({ type: MESSAGE.probe, probe: request });
}

/** 「最近入库」记录（后台维护在 chrome.storage.local，侧栏打开时拉一次以清角标）。 */
export function requestRecent(): Promise<RecentReply> {
  return callBackend<RecentItem[]>({ type: MESSAGE.recent });
}

/** 侧栏批量入库完成后追加一条「最近入库」（失败不重试，不阻塞队列）。 */
export function pushRecentItem(item: RecentItem): void {
  void chrome.runtime.sendMessage({ type: MESSAGE.recentPush, recentItem: item }).catch(() => {
    // worker 被回收时可能没人接，忽略：recent 只是反馈。
  });
}
