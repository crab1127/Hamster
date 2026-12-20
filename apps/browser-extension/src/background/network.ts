import {
  canonicalUrl,
  fileNameOf,
  isStreamManifest,
  isStreamSegment,
  isUnimportableImage,
  kindFromRequest,
  kindFromResource,
  looksLikeSegment,
  mediaId,
  SOURCE_RANK,
} from "@/shared/media";
import type { MediaItem, MediaKind, MediaResourceHint, MediaSource, NetworkSnapshot } from "@/shared/media";

/**
 * 网络嗅探（批次 4 / D-069，D-074 修订）。
 *
 * MV3 里 `webRequest` 只能观察、不能阻断，这对我们刚好够用：只看响应头里的
 * `content-type` 与 `content-length` / `content-range`，按标签页攒起来给侧栏取。
 *
 * 过滤规则（D-074 放宽后）：
 * 1. `image` 类型只要顶层框架——iframe 里的广告位不占列表；`media` / `xmlhttprequest`
 *    / `object` 三类放开到全部框架，否则把播放器放进 iframe 的站一条视频都看不到；
 * 2. 2xx 与 304——304 是缓存命中，devtools 里看得见，列表里不能凭空消失；
 * 3. 类型判不出来才丢，且判定顺序是 MIME → `details.type` → URL 后缀，
 *    否则「无后缀 CDN + application/octet-stream」这种最常见的媒体会被整类漏掉。
 *
 * 状态放内存 Map，并异步镜像到 `chrome.storage.session`：service worker 空闲会被回收，
 * 而用户打开侧栏时往往就是冷启动，不落盘的话刚加载完的页面一条记录都没有。
 * **记录带 `pageUrl`**：冷启动时 worker 是在「上一页 → 新页」之后才被唤醒的，
 * 少了这层身份校验，`storage.session` 里的旧页条目会被当成新页的素材捞回来（D-074）。
 */

/** 单个标签页最多留多少条：与 DOM 嗅探的 600 条对齐，再多只是撑爆消息体。 */
const MAX_PER_TAB = 600;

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

/**
 * 只对顶层框架生效的类型。
 *
 * 广告位绝大多数是「iframe + 图片」，按这个口径挡掉；反过来音视频与 XHR 必须全帧放行，
 * 否则 YouTube / Vimeo / 各家嵌入播放器（页面里就是一个 iframe）永远嗅不到。
 */
const TOP_FRAME_ONLY_TYPES = new Set<string>(["image"]);

interface TabNetwork {
  items: MediaItem[];
  truncated: boolean;
  segments: number;
  updatedAt: number;
  /** 这份记录属于哪个页面（规范化后去掉 fragment）；null = 还没确认过。 */
  pageUrl: string | null;
  /**
   * 这一页出现过 m3u8 / mpd 清单（迭代 23 / D-078）。
   *
   * 只有出现过清单，`.ts` / `.m4s` 才是「同一个流被切开的块」；没有清单时它很可能
   * 就是完整视频，无条件当分片会整类漏掉。
   */
  manifestSeen: boolean;
}

const records = new Map<number, TabNetwork>();

/**
 * 标签页 → 当前页面地址。
 *
 * `accept()` 是同步回调（webRequest 不给 await 的机会），只能从这里取页面身份。
 * worker 每次启动先 `chrome.tabs.query({})` 灌一遍，之后靠 `tabs.onUpdated` 维护。
 */
const pageUrls = new Map<number, string>();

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

/**
 * `content-range: bytes 0-1023/4823019` 里的 total 才是文件体积。
 *
 * 视频几乎都是 206 分段取的，`content-length` 只是这一段的大小（常见几百 KB），
 * 早期直接拿它当体积，2MB 的视频会显示成 300KB（D-074）。
 */
function parseRangeTotal(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const match = /\/(\d+)\s*$/.exec(raw);
  const total = match ? Number.parseInt(match[1], 10) : Number.NaN;
  return Number.isFinite(total) && total > 0 ? total : null;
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

/**
 * 按 URL 直接读浏览器 Cookie 罐，拼成 `Cookie` 请求头。
 *
 * `webRequest` 缓存是「观察到请求才有」：扩展重载前就加载好的资源、命中 HTTP 缓存的
 * 资源、worker 当时在休眠的请求都抓不到。这里用 `chrome.cookies.getAll` 兜底，
 * 顺带覆盖 HttpOnly Cookie。读不到 / 权限不可用时返回 null，不影响主流程。
 */
export async function readCookieHeader(url: string): Promise<string | null> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const cookies = await chrome.cookies.getAll({ url: parsed.href });
    if (cookies.length === 0) {
      return null;
    }
    return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  } catch {
    return null;
  }
}

function recordOf(tabId: number): TabNetwork {
  let record = records.get(tabId);
  if (record === undefined) {
    record = {
      items: [],
      truncated: false,
      segments: 0,
      updatedAt: 0,
      pageUrl: pageUrls.get(tabId) ?? null,
      manifestSeen: false,
    };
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

interface Incoming {
  url: string;
  kind: MediaKind;
  mime: string | null;
  size: number | null;
  source: MediaSource;
}

/**
 * 记一条素材。
 *
 * 同 URL 再来一次只更新体积 / MIME / 来源：图片站的分页组件会把同一张图反复请求
 * （`cache-control: no-store` 的站尤其如此），每来一次就多一条会迅速顶满上限。
 */
function insert(tabId: number, incoming: Incoming): void {
  const canonical = canonicalUrl(incoming.url);
  const record = recordOf(tabId);
  const id = mediaId(incoming.kind, canonical);
  const existing = indexOf(record, id);

  if (existing >= 0) {
    const item = record.items[existing];
    const better = SOURCE_RANK[incoming.source] > SOURCE_RANK[item.source];
    const merged =
      item.size === null ? incoming.size : incoming.size === null ? item.size : Math.max(item.size, incoming.size);
    record.items[existing] = {
      ...item,
      size: merged,
      mime: item.mime ?? incoming.mime,
      // 后到的「网络」比先到的「性能」可信，来源徽标跟着升级。
      source: better ? incoming.source : item.source,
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
    kind: incoming.kind,
    url: canonical,
    thumbnailUrl: null,
    posterUrl: null,
    label: fileNameOf(canonical),
    width: null,
    height: null,
    duration: null,
    size: incoming.size,
    mime: incoming.mime,
    source: incoming.source,
    // AVIF / HEIC 能列不能入库（D-078）：界面禁用勾选并说明原因。
    importable: !isUnimportableImage(canonical, incoming.mime),
    pageUrl: record.pageUrl ?? pageUrls.get(tabId) ?? null,
  });
  record.updatedAt = Date.now();
  schedulePersist();
}

function countSegment(tabId: number): void {
  const record = recordOf(tabId);
  // HLS 的 .ts / DASH 的 .m4s：一个视频几百个分片，列出来毫无意义，只计数。
  record.segments += 1;
  record.updatedAt = Date.now();
  schedulePersist();
}

/**
 * 记一条响应，返回「是否是可入库媒体」——只有 true 才继续留住请求头（D-073）。
 */
function acceptResponse(
  tabId: number,
  url: string,
  mime: string | null,
  size: number | null,
  requestType: string,
): boolean {
  const canonical = canonicalUrl(url);
  const record = recordOf(tabId);
  // 清单先记下来：同一批里分片可能排在清单前面，否则这一批的 `.ts` 会被当成整片收。
  if (isStreamManifest(canonical, mime)) {
    record.manifestSeen = true;
  }
  if (isStreamSegment(canonical, mime, record.manifestSeen)) {
    countSegment(tabId);
    return false;
  }
  const kind = kindFromRequest(requestType, mime, canonical);
  if (kind === null) {
    return false;
  }
  insert(tabId, { url: canonical, kind, mime, size, source: "network" });
  return true;
}

/**
 * 页面内容脚本上报的资源（D-074）。
 *
 * 它补的是 `webRequest` 的结构性盲区：worker 睡着时的事件根本收不到，而内容脚本从
 * `document_start` 起就在攒 `performance` 条目，还能顺手把 worker 唤醒。
 * 子框架只收音视频／清单，不收图片——iframe 广告位的图不该占列表。
 */
export function noteResourceHints(tabId: number, hints: MediaResourceHint[], subframe: boolean): void {
  if (hints.length === 0) {
    return;
  }
  const record = recordOf(tabId);
  // 同一批里清单可能排在分片后面，先整体扫一遍再判分片。
  for (const hint of hints) {
    if (isStreamManifest(hint.url, null)) {
      record.manifestSeen = true;
    }
  }

  let touched = false;
  for (const hint of hints) {
    const canonical = canonicalUrl(hint.url);
    if (isStreamSegment(canonical, null, record.manifestSeen)) {
      countSegment(tabId);
      touched = true;
      continue;
    }
    // 没有清单的 `.ts` / `.m4s` 可能是完整视频，别当分片丢掉。
    const kind =
      kindFromResource(canonical, hint.initiatorType) ??
      (!record.manifestSeen && looksLikeSegment(canonical) ? "video" : null);
    if (kind === null || (subframe && kind === "image")) {
      continue;
    }
    insert(tabId, {
      url: canonical,
      kind,
      mime: null,
      // 视频的体积只信 `content-length` / `content-range`；`transferSize` 是 Range 片段（D-070）。
      size: kind === "image" ? hint.size : null,
      source: "performance",
    });
    touched = true;
  }
  if (touched) {
    record.updatedAt = Date.now();
    schedulePersist();
  }
}

/**
 * 同一条请求可能被 `onHeadersReceived` 与 `onResponseStarted` 都看到，只处理第一次。
 *
 * 两个事件是**互补**的：MV3 下 Service Worker 拦截后返回的响应常常不触发
 * `onHeadersReceived`，而 `onResponseStarted` 能补上（迭代 23 / D-078）。
 * 反过来 `onHeadersReceived` 来得更早，能在响应体开始传之前就记下体积。
 */
const seenRequests = new Set<string>();
const MAX_SEEN_REQUESTS = 2_000;

function firstSeen(requestId: string): boolean {
  if (seenRequests.has(requestId)) {
    return false;
  }
  seenRequests.add(requestId);
  if (seenRequests.size > MAX_SEEN_REQUESTS) {
    seenRequests.clear();
  }
  return true;
}

/**
 * 记一条响应。
 *
 * 不再按 statusCode 白名单过滤（D-078）：404 / 500 的 `text/html` 会被 `kindFromRequest`
 * 判成 null 自然丢弃，而按状态码过滤会误伤「SW 返回的 200 但没有标准状态码」的情况。
 */
function handleResponse(
  details:
    | chrome.webRequest.OnHeadersReceivedDetails
    | chrome.webRequest.OnResponseStartedDetails,
): void {
  if (details.tabId < 0) {
    return;
  }
  if (!WATCHED_TYPES.includes(details.type)) {
    return;
  }
  if (TOP_FRAME_ONLY_TYPES.has(details.type) && details.frameId !== 0) {
    return;
  }

  const mime = readHeader(details.responseHeaders, "content-type");
  // 206 的 content-length 只是这一段，`content-range` 的 total 才是文件大小。
  const size =
    parseRangeTotal(readHeader(details.responseHeaders, "content-range")) ??
    parseSize(readHeader(details.responseHeaders, "content-length"));

  const headers = pendingHeaders.get(details.requestId);
  pendingHeaders.delete(details.requestId);
  if (acceptResponse(details.tabId, details.url, mime, size, details.type) && headers) {
    rememberHeaders(details.url, headers);
  }
}

/**
 * 只观察，不回 `BlockingResponse`：MV3 里普通扩展已经没有阻断能力，
 * 返回 `undefined` 就是「这条请求照常走」。
 */
function onHeadersReceived(
  details: chrome.webRequest.OnHeadersReceivedDetails,
): chrome.webRequest.BlockingResponse | undefined {
  if (firstSeen(details.requestId)) {
    handleResponse(details);
  }
  return undefined;
}

/** 兜住 `onHeadersReceived` 不触发的情况（SW / 缓存响应，D-078）。 */
function onResponseStarted(details: chrome.webRequest.OnResponseStartedDetails): void {
  if (firstSeen(details.requestId)) {
    handleResponse(details);
  }
}

function forgetRequest(details: { requestId: string }): void {
  pendingHeaders.delete(details.requestId);
}

/** worker 启动时把「标签页 → 当前页面地址」灌一遍，`accept()` 才能标对归属。 */
async function syncTabUrls(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id === undefined) {
        continue;
      }
      pageUrls.set(tab.id, tab.url ? canonicalUrl(tab.url) : "");
    }
  } catch {
    // 拿不到就留空：后续 `tabs.onUpdated` 会补，`accept()` 里 pageUrl 允许为 null。
  }
}

/** 单个标签页的当前地址；标签页已关或读不到返回 null。 */
async function readTabUrl(tabId: number): Promise<string | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url ? canonicalUrl(tab.url) : "";
    pageUrls.set(tabId, url);
    return url;
  } catch {
    return null;
  }
}

/** 订阅必须写在模块顶层：service worker 冷启动时立刻生效，页面加载的请求才不会漏。 */
function subscribe(): void {
  try {
    chrome.webRequest.onHeadersReceived.addListener(
      onHeadersReceived,
      { urls: ["http://*/*", "https://*/*"], types: WATCHED_TYPES },
      ["responseHeaders"],
    );
    // 与 onHeadersReceived 互补：SW 拦截 / 缓存命中的响应常常只有这一个事件能收到（D-078）。
    chrome.webRequest.onResponseStarted.addListener(
      onResponseStarted,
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
    if (changeInfo.url !== undefined) {
      pageUrls.set(tabId, canonicalUrl(changeInfo.url));
    }
    // **只有真正的导航（status=loading）才清空**。
    // SPA 的 `pushState` 也会带 `changeInfo.url`，但页面并没有重新加载——清空会把用户
    // 滚了半天攒下的网络记录全丢掉（迭代 23 / D-078）。旧条目的 `pageUrl` 对不上新地址，
    // `getNetworkSnapshot` 会逐条过滤，不需要整表删。
    if (changeInfo.status !== "loading") {
      return;
    }
    if (records.delete(tabId) || pageUrls.has(tabId)) {
      schedulePersist();
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    pageUrls.delete(tabId);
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
  // 必须先等 hydration：worker 冷启动时先来的是「新页面的一条请求」，
  // 那时 `records` 里还没有 `storage.session` 里的旧条目，直接序列化会把它们整份覆盖掉
  // （实测：首屏 4 条已经在 session 里，一条新请求落盘后就只剩 1 条）。
  await ready();
  try {
    const payload: Record<string, TabNetwork> = {};
    for (const [tabId, record] of records) {
      // 落盘前补上页面身份：`accept()` 是同步回调，创建记录时可能还不知道当前 URL。
      record.pageUrl ??= pageUrls.get(tabId) ?? null;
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
 * **前提是这份记录确实属于当前这一页**：`pageUrl` 对不上的整条丢掉，
 * 不然上一页的图会混进新页（D-074）。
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
      const savedPage = typeof saved.pageUrl === "string" && saved.pageUrl !== "" ? saved.pageUrl : null;
      const livePage = pageUrls.get(tabId) ?? null;
      if (savedPage !== null && livePage !== null && savedPage !== livePage) {
        continue;
      }
      const items = saved.items.filter(isItem).map((item) => ({
        ...item,
        // 旧版本落盘的条目没有这两个字段，补默认值（D-078 之后才有）。
        importable: item.importable !== false,
        pageUrl: item.pageUrl ?? savedPage ?? null,
      }));
      const current = records.get(tabId);
      if (current === undefined) {
        records.set(tabId, {
          items,
          truncated: saved.truncated === true,
          segments: typeof saved.segments === "number" ? saved.segments : 0,
          updatedAt: typeof saved.updatedAt === "number" ? saved.updatedAt : 0,
          pageUrl: savedPage ?? livePage,
          manifestSeen: saved.manifestSeen === true,
        });
      } else {
        current.pageUrl ??= savedPage ?? livePage;
        current.manifestSeen ||= saved.manifestSeen === true;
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
  hydration ??= syncTabUrls().then(load);
  return hydration;
}

/** 侧栏取当前标签页的网络嗅探结果。 */
export async function getNetworkSnapshot(tabId: number): Promise<NetworkSnapshot> {
  await ready();
  const livePage = await readTabUrl(tabId);

  let record = records.get(tabId);
  if (record === undefined && livePage !== null) {
    record = {
      items: [],
      truncated: false,
      segments: 0,
      updatedAt: 0,
      pageUrl: livePage,
      manifestSeen: false,
    };
    records.set(tabId, record);
  }

  // 逐条校验页面身份（迭代 23 / D-078）：SPA 换路由时只丢对不上的条目，
  // 不再整表删除——整表删会把「页面没重新加载、素材还在」的那批一起丢掉。
  if (record !== undefined && livePage !== null) {
    const kept = record.items.filter(
      (item) => item.pageUrl == null || item.pageUrl === livePage,
    );
    if (kept.length !== record.items.length) {
      record.items = kept;
      record.updatedAt = Date.now();
      schedulePersist();
    }
    record.pageUrl = livePage;
  }

  return {
    tabId,
    items: record ? record.items : [],
    truncated: record?.truncated ?? false,
    segments: record?.segments ?? 0,
    updatedAt: record?.updatedAt ?? 0,
  };
}

subscribe();
