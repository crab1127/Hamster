import { canonicalUrl, fileNameOf, isStreamSegment, kindFromMime, kindFromUrl, mediaId } from "@/shared/media";
import type { MediaItem, MediaKind, NetworkSnapshot } from "@/shared/media";

/**
 * 网络嗅探（批次 4 / D-069）。
 *
 * MV3 里 `webRequest` 只能观察、不能阻断，这对我们刚好够用：只看响应头里的
 * `content-type` 与 `content-length`，按标签页攒起来给侧栏取。
 *
 * 三道过滤，都是为了「列表里只出现用户真正想要的东西」：
 * 1. 只要顶层框架（`frameId === 0`）——iframe 里的广告图 DOM 也扫不到，两路保持一致；
 * 2. 只要 2xx——重定向与 204 没有实体；
 * 3. 只留能判出类型的——HTML / JSON / 字体在这里就被丢掉，不占列表。
 *
 * 状态放内存 Map，并异步镜像到 `chrome.storage.session`：service worker 空闲会被回收，
 * 而用户打开侧栏时往往就是冷启动，不落盘的话刚加载完的页面一条记录都没有。
 * session 域在浏览器重启后自动清空，正好不用操心过期数据。
 */

/** 单个标签页最多留多少条：400 条已经比任何手工筛选都多，再多只是撑爆消息体。 */
const MAX_PER_TAB = 400;

/** 一页的抖音式信息流能拉出上千个请求，去抖后一次性写，避免反复序列化。 */
const PERSIST_DELAY_MS = 800;

const STORAGE_KEY = "mediaforge.network";

/**
 * 原请求头（D-073）。只留在 service worker 内存里：
 * - 不写 `storage.session` / `storage.local`，worker 回收即消失；
 * - 不挂到 `MediaItem` 上，侧栏 React state 里看不到 cookie；
 * - 只给本机服务端下载这一张图时用，跨站重定向由服务端丢弃。
 */
export interface RequestHeaders {
  referer: string | null;
  cookie: string | null;
  userAgent: string | null;
  capturedAt: number;
}

/** `onSendHeaders` 与 `onHeadersReceived` 之间按 requestId 暂存。 */
const pendingHeaders = new Map<string, RequestHeaders>();
/** 已确认是媒体资源的请求头，按规范化 URL 给入库时查。 */
const capturedHeaders = new Map<string, RequestHeaders>();
const MAX_CAPTURED = 200;
const HEADER_TTL_MS = 5 * 60 * 1000;

/** 需要观察的请求类型：图片、音视频元素、XHR/fetch 抓的媒体，以及 preload 走的 other。 */
const WATCHED_TYPES: `${chrome.webRequest.ResourceType}`[] = [
  "image",
  "media",
  "xmlhttprequest",
  "other",
  "object",
];

interface TabNetwork {
  items: MediaItem[];
  truncated: boolean;
  segments: number;
  updatedAt: number;
}

const records = new Map<number, TabNetwork>();

let hydration: Promise<void> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function readHeader(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string | null {
  if (!headers) {
    return null;
  }
  const wanted = name.toLowerCase();
  for (const header of headers) {
    if (header.name?.toLowerCase() === wanted) {
      return header.value ?? null;
    }
  }
  return null;
}

function parseSize(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const value = Number.parseInt(raw, 10);
  // `content-length` 在分块传输时缺失，也可能被中间层写成非数字。
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** 请求头里的 Cookie / Referer / UA 都是单值头，取第一个即可。 */
function onSendHeaders(details: chrome.webRequest.OnSendHeadersDetails): void {
  const referer = readHeader(details.requestHeaders, "referer");
  const cookie = readHeader(details.requestHeaders, "cookie");
  const userAgent = readHeader(details.requestHeaders, "user-agent");
  if (referer === null && cookie === null && userAgent === null) {
    return;
  }
  pendingHeaders.set(details.requestId, {
    referer,
    cookie,
    userAgent,
    capturedAt: Date.now(),
  });
}

/** 只有确认是可入库媒体时才留住请求头；普通 HTML / JSON 的头不带 cookie 到处跑。 */
function rememberHeaders(url: string, headers: RequestHeaders): void {
  if (headers.cookie === null && headers.referer === null && headers.userAgent === null) {
    return;
  }
  const key = canonicalUrl(url);
  capturedHeaders.delete(key);
  capturedHeaders.set(key, headers);
  while (capturedHeaders.size > MAX_CAPTURED) {
    const oldest = capturedHeaders.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    capturedHeaders.delete(oldest);
  }
}

/** 供 service worker 的 `api.ts` 在发 import 请求前补齐原站头。 */
export function getRequestHeaders(url: string): RequestHeaders | null {
  const key = canonicalUrl(url);
  const headers = capturedHeaders.get(key);
  if (!headers) {
    return null;
  }
  if (Date.now() - headers.capturedAt > HEADER_TTL_MS) {
    capturedHeaders.delete(key);
    return null;
  }
  return headers;
}

function recordOf(tabId: number): TabNetwork {
  let record = records.get(tabId);
  if (record === undefined) {
    record = { items: [], truncated: false, segments: 0, updatedAt: 0 };
    records.set(tabId, record);
  }
  return record;
}

function indexOf(record: TabNetwork, id: string): number {
  for (let i = 0; i < record.items.length; i += 1) {
    if (record.items[i].id === id) {
      return i;
    }
  }
  return -1;
}

/**
 * 记一条响应。
 *
 * 同 URL 再来一次只更新体积 / MIME：图片站的分页组件会把同一张图反复请求
 * （`cache-control: no-store` 的站尤其如此），每来一次就多一条会迅速顶满上限。
 */
function accept(tabId: number, url: string, mime: string | null, size: number | null): void {
  const canonical = canonicalUrl(url);
  const kind: MediaKind | null = kindFromMime(mime) ?? kindFromUrl(canonical);
  if (kind === null) {
    return;
  }

  const record = recordOf(tabId);

  if (isStreamSegment(canonical, mime)) {
    // HLS 的 .ts / DASH 的 .m4s：一个视频几百个分片，列出来毫无意义，只计数。
    record.segments += 1;
    record.updatedAt = Date.now();
    schedulePersist();
    return;
  }

  const id = mediaId(kind, canonical);
  const existing = indexOf(record, id);
  if (existing >= 0) {
    const item = record.items[existing];
    record.items[existing] = {
      ...item,
      size: item.size === null ? size : size === null ? item.size : Math.max(item.size, size),
      mime: item.mime ?? mime,
    };
    record.updatedAt = Date.now();
    schedulePersist();
    return;
  }

  if (record.items.length >= MAX_PER_TAB) {
    record.truncated = true;
    return;
  }

  record.items.push({
    id,
    kind,
    url: canonical,
    thumbnailUrl: null,
    posterUrl: null,
    label: fileNameOf(canonical),
    width: null,
    height: null,
    duration: null,
    size,
    mime,
    source: "network",
  });
  record.updatedAt = Date.now();
  schedulePersist();
}

/**
 * 只观察，不回 `BlockingResponse`：MV3 里普通扩展已经没有阻断能力，
 * 返回 `undefined` 就是「这条请求照常走」。
 */
function onHeadersReceived(
  details: chrome.webRequest.OnHeadersReceivedDetails,
): chrome.webRequest.BlockingResponse | undefined {
  const headers = pendingHeaders.get(details.requestId);
  pendingHeaders.delete(details.requestId);
  if (details.tabId < 0 || details.frameId !== 0) {
    return undefined;
  }
  if (!WATCHED_TYPES.includes(details.type)) {
    return undefined;
  }
  if (details.statusCode < 200 || details.statusCode >= 300) {
    return undefined;
  }

  const mime = readHeader(details.responseHeaders, "content-type");
  const size = parseSize(readHeader(details.responseHeaders, "content-length"));
  if (headers) {
    rememberHeaders(details.url, headers);
  }
  accept(details.tabId, details.url, mime, size);
  return undefined;
}

function forgetRequest(details: { requestId: string }): void {
  pendingHeaders.delete(details.requestId);
}

/** 订阅必须写在模块顶层：service worker 冷启动时立刻生效，页面加载的请求才不会漏。 */
function subscribe(): void {
  try {
    chrome.webRequest.onHeadersReceived.addListener(
      onHeadersReceived,
      { urls: ["http://*/*", "https://*/*"], types: WATCHED_TYPES },
      ["responseHeaders"],
    );
    // `extraHeaders` 是 Chrome 85+ 才能看到 Cookie / Referer 的开关。
    // 只在 service worker 内存里暂存，拿到响应头后就丢掉 requestId 那份。
    chrome.webRequest.onSendHeaders.addListener(
      onSendHeaders,
      { urls: ["http://*/*", "https://*/*"] },
      // Chrome 不把这些 enum 暴露成运行时对象，只能用字符串字面量。
      ["requestHeaders", "extraHeaders"],
    );
    chrome.webRequest.onCompleted.addListener(forgetRequest, { urls: ["http://*/*", "https://*/*"] });
    chrome.webRequest.onErrorOccurred.addListener(forgetRequest, {
      urls: ["http://*/*", "https://*/*"],
    });
  } catch (error) {
    // 权限被用户手动收回时别让整个 worker 挂掉：退化成只有 DOM + performance 两路。
    console.warn("[MediaForge] 网络嗅探未启用", error);
  }

  // 导航（含同址刷新）意味着换了页面：旧记录必须清掉，否则会把上一页素材带进列表。
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url === undefined && changeInfo.status !== "loading") {
      return;
    }
    if (records.delete(tabId)) {
      schedulePersist();
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (records.delete(tabId)) {
      schedulePersist();
    }
  });
}

function schedulePersist(): void {
  if (persistTimer !== null) {
    return;
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persist();
  }, PERSIST_DELAY_MS);
}

async function persist(): Promise<void> {
  try {
    const payload: Record<string, TabNetwork> = {};
    for (const [tabId, record] of records) {
      payload[String(tabId)] = record;
    }
    await chrome.storage.session.set({ [STORAGE_KEY]: payload });
  } catch {
    // session 域不可用（旧版本 / 隐私模式）：纯内存模式，功能不受影响。
  }
}

function isItem(value: unknown): value is MediaItem {
  const item = value as MediaItem | null;
  return (
    typeof item === "object" &&
    item !== null &&
    typeof item.id === "string" &&
    typeof item.url === "string" &&
    (item.kind === "image" || item.kind === "video" || item.kind === "audio")
  );
}

/**
 * 从 session 域恢复上次的记录。
 *
 * 冷启动期间可能已经有新请求进表（worker 是被请求唤醒的），所以对已存在的标签页
 * 做「按 id 补缺」而不是整体覆盖——新记录优先，旧记录只补没见过的。
 */
async function load(): Promise<void> {
  try {
    const stored = await chrome.storage.session.get(STORAGE_KEY);
    const raw = stored[STORAGE_KEY] as Record<string, TabNetwork> | undefined;
    if (!raw || typeof raw !== "object") {
      return;
    }
    for (const [key, saved] of Object.entries(raw)) {
      const tabId = Number(key);
      if (!Number.isInteger(tabId) || !Array.isArray(saved?.items)) {
        continue;
      }
      const items = saved.items.filter(isItem);
      const current = records.get(tabId);
      if (current === undefined) {
        records.set(tabId, {
          items,
          truncated: saved.truncated === true,
          segments: typeof saved.segments === "number" ? saved.segments : 0,
          updatedAt: typeof saved.updatedAt === "number" ? saved.updatedAt : 0,
        });
      } else {
        for (const item of items) {
          if (indexOf(current, item.id) < 0) {
            current.items.push(item);
          }
        }
      }
    }
  } catch {
    // 同上：读不到就当第一次运行。
  }
}

function ready(): Promise<void> {
  hydration ??= load();
  return hydration;
}

/** 侧栏取当前标签页的网络嗅探结果。 */
export async function getNetworkSnapshot(tabId: number): Promise<NetworkSnapshot> {
  await ready();
  const record = records.get(tabId);
  return {
    tabId,
    items: record ? record.items : [],
    truncated: record?.truncated ?? false,
    segments: record?.segments ?? 0,
    updatedAt: record?.updatedAt ?? 0,
  };
}

subscribe();
