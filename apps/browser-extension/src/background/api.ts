import {
  API_TIMEOUT_MS,
  ASSET_CLIPS_PATH,
  ASSET_LINKS_PATH,
  ASSET_SCREENSHOTS_PATH,
  ASSET_TEXTS_PATH,
  COLLECT_PROBE_PATH,
  COLLECT_TASKS_PATH,
  IMPORT_TIMEOUT_MS,
  IMPORT_URL_PATH,
  PROBE_TIMEOUT_MS,
} from "@/shared/config";
import type {
  ApiReply,
  CollectCreateRequest,
  CollectTaskView,
  CreateClipRequest,
  CreateClipResult,
  CreateLinkRequest,
  CreateTextRequest,
  CreateWebAssetResult,
  ImportUrlRequest,
  ImportUrlResult,
  ProbeRequest,
  ProbeResponse,
  ScreenshotQuery,
  ScreenshotResult,
} from "@/shared/messages";
import { connectServer } from "@/shared/server";
import { t } from "@/i18n/core";
import { getRequestHeaders, readCookieHeader } from "./network";

/**
 * 服务端 HTTP 客户端（只在 service worker 里用）。
 *
 * 为什么必须放后台：侧栏是扩展页面，没有 `127.0.0.1:18321~18331` 的
 * host 权限，跨源 POST 会被 CORS 挡；service worker 有 host_permissions，
 * 而且 `connectServer()` 已经探出了**实际连上的**地址（端口会漂移，D-066）。
 *
 * 每个请求都重新解析一次地址：`connectServer()` 内部有 storage 记忆与进程内缓存，
 * 命中时只发一个 `/api/health`；服务端换端口 / 重启也能自愈。
 */

type FetchInit = {
  method: "GET" | "POST";
  /** JSON 请求体；与 `raw` 互斥。 */
  body?: unknown;
  /** 原始字节请求体（截图上传是几 MB 的 PNG，套 JSON + base64 只会白白胖 33%）。 */
  raw?: Blob;
  /** `raw` 的 content-type，默认 `application/octet-stream`。 */
  contentType?: string;
  timeoutMs?: number;
};

/** 失败分支与 T 无关，单独抽出，`call<T>` 不必到处 `as ApiReply<T>`。 */
interface ApiFailure {
  ok: false;
  code: string;
  message: string;
  status: number | null;
}

function failure(code: string, message: string, status: number | null): ApiFailure {
  return { ok: false, code, message, status };
}

async function call<T>(path: string, init: FetchInit): Promise<ApiReply<T>> {
  let baseUrl: string;
  try {
    const server = await connectServer();
    if (!server.ok) {
      // OFFLINE 是扩展侧自造的码：侧栏据此显示「先启动桌面版」而不是一长串端口。
      return failure("OFFLINE", t("api.offline"), null);
    }
    baseUrl = server.baseUrl;
  } catch (error) {
    return failure("OFFLINE", errorText(error), null);
  }

  const headers = init.raw
    ? { "content-type": init.contentType ?? "application/octet-stream" }
    : init.body === undefined
      ? undefined
      : { "content-type": "application/json" };
  const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: init.method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs ?? API_TIMEOUT_MS),
    });
  } catch (error) {
    // fetch 抛错通常是连接被拒 / 超时（服务端正在下载大图时尤其可能）。
    return failure("NETWORK", errorText(error), null);
  }

  const text = await response.text().catch(() => "");
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    // 统一错误体：{ error: { code, message, details? } }
    const errorBody = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    return failure(
      errorBody?.code ?? `HTTP_${response.status}`,
      errorBody?.message ?? t("api.httpError", { status: response.status }),
      response.status,
    );
  }

  if (payload === null) {
    return failure("BAD_RESPONSE", t("api.badResponse"), response.status);
  }
  return { ok: true, data: payload as T };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `POST /api/import/url`：同步下载一张远程图片并入库。 */
export async function importUrl(
  request: ImportUrlRequest,
  requestUrl?: string,
): Promise<ApiReply<ImportUrlResult>> {
  // 原站请求头只在这里补：侧栏 / React state 里始终没有 cookie。
  // 页面地址作为 referer 兜底（D-071），抓到原请求 referer 时优先用它绕防盗链。
  // B 站封面入库地址是 WebP，但浏览器实际请求的是 AVIF——请求头得按后者查。
  const target = requestUrl ?? request.url;
  const captured = getRequestHeaders(target);
  const enriched: ImportUrlRequest = {
    ...request,
    referer: captured?.referer ?? request.referer,
    cookie: await resolveCookie(target, request.cookie, captured?.cookie),
    user_agent: captured?.userAgent ?? undefined,
  };
  return call<ImportUrlResult>(IMPORT_URL_PATH, {
    method: "POST",
    body: enriched,
    // 服务端要先把整张图下载完再解析魔数，慢站需要更长的窗口。
    timeoutMs: IMPORT_TIMEOUT_MS,
  });
}

/**
 * 取最终 Cookie：显式传入 > webRequest 抓到的原请求头 > 直接读 Cookie 罐兜底。
 *
 * 兜底覆盖「请求发生在扩展加载之前 / 命中缓存 / worker 休眠没观察到」的情况，
 * 也能拿到 HttpOnly Cookie。
 */
async function resolveCookie(
  targetUrl: string,
  explicit: string | undefined,
  captured: string | null | undefined,
): Promise<string | undefined> {
  const direct = explicit ?? captured ?? undefined;
  if (direct) {
    return direct;
  }
  return (await readCookieHeader(targetUrl)) ?? undefined;
}

/**
 * 给建任务请求补原站请求头（Cookie / Referer / UA）。
 *
 * 侧栏与内容脚本拿不到 cookie，只有 service worker 能补：先查 `webRequest` 缓存，
 * 没命中再按 URL 直接读 Cookie 罐。请求头按 `requestUrl`（浏览器实际加载的地址）查，
 * 没有就按任务 URL 查。已显式带上的字段不覆盖。
 */
async function enrichCollectRequest(
  request: CollectCreateRequest,
  requestUrl?: string,
): Promise<CollectCreateRequest> {
  if (request.kind === "torrent" || request.kind === "screenshot") {
    return request;
  }
  const selection = request.selection;
  const target = requestUrl ?? selection.url;
  const captured = getRequestHeaders(target);
  const cookie = await resolveCookie(target, selection.cookie, captured?.cookie);
  const referer = selection.referer ?? captured?.referer ?? undefined;
  const userAgent = selection.user_agent ?? captured?.userAgent ?? undefined;
  if (cookie === selection.cookie && referer === selection.referer && userAgent === selection.user_agent) {
    return request;
  }
  return {
    ...request,
    selection: {
      ...selection,
      referer,
      cookie,
      user_agent: userAgent,
    },
  } as CollectCreateRequest;
}

/** `POST /api/collect/tasks`：按类型与选择信息建下载任务（收到即入队下载）。 */
export async function createCollect(
  request: CollectCreateRequest,
  requestUrl?: string,
): Promise<ApiReply<CollectTaskView>> {
  const enriched = await enrichCollectRequest(request, requestUrl);
  return call<CollectTaskView>(COLLECT_TASKS_PATH, {
    method: "POST",
    body: enriched,
    // 截图任务请求体是 base64 PNG（可达数十 MB），给导入那一档超时。
    timeoutMs: request.kind === "screenshot" ? IMPORT_TIMEOUT_MS : API_TIMEOUT_MS,
  });
}

/** Blob → base64（不带 `data:` 前缀）。分块拼二进制串，避免一次展开过大参数栈。 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/** 截图走任务：PNG 转 base64，POST `/api/collect/tasks` `kind=screenshot`。 */
export async function createScreenshotTask(
  blob: Blob,
  query: ScreenshotQuery,
): Promise<ApiReply<CollectTaskView>> {
  let base64: string;
  try {
    base64 = await blobToBase64(blob);
  } catch (error) {
    return {
      ok: false,
      code: "ENCODE_FAILED",
      message: error instanceof Error ? error.message : String(error),
      status: null,
    };
  }
  return createCollect({
    kind: "screenshot",
    selection: {
      base64,
      shot_kind: query.kind,
      page_url: query.page_url,
      title: query.title,
    },
  });
}

/** `GET /api/collect/tasks`：按 id 找任务进度（服务端没有单条查询接口）。 */
export function listCollect(): Promise<ApiReply<CollectTaskView[]>> {
  return call<CollectTaskView[]>(COLLECT_TASKS_PATH, { method: "GET" });
}

/**
 * `POST /api/collect/probe`：纯解析一个链接，返回 `{ kind, content }`。
 *
 * 与 import 一样，把原站请求头补上：B 站这类站点不带 Referer 会直接 403，
 * 而拖进来的链接多半正是从那个页面复制的。请求头按被解析的地址查。
 */
export async function probeUrl(request: ProbeRequest): Promise<ApiReply<ProbeResponse>> {
  const captured = getRequestHeaders(request.url);
  const enriched: ProbeRequest = {
    ...request,
    referer: request.referer ?? captured?.referer ?? undefined,
    cookie: await resolveCookie(request.url, request.cookie, captured?.cookie),
    user_agent: request.user_agent ?? captured?.userAgent ?? undefined,
  };
  return call<ProbeResponse>(COLLECT_PROBE_PATH, {
    method: "POST",
    body: enriched,
    // 服务端上限 30s（跑一次 yt-dlp），这边给足余量。
    timeoutMs: PROBE_TIMEOUT_MS,
  });
}

/**
 * `POST /api/assets/links`：把一个网址存成素材（迭代 23）。
 *
 * 按网址幂等：收藏过的链接不会新建，服务端返回 `deduped=true` 与原记录。
 * 纯 DB 写入，不需要 import 那种长超时。
 */
export function createLink(request: CreateLinkRequest): Promise<ApiReply<CreateWebAssetResult>> {
  return call<CreateWebAssetResult>(ASSET_LINKS_PATH, { method: "POST", body: request });
}

/** `POST /api/assets/texts`：把选中文字存成一条素材。 */
export function createText(request: CreateTextRequest): Promise<ApiReply<CreateWebAssetResult>> {
  return call<CreateWebAssetResult>(ASSET_TEXTS_PATH, { method: "POST", body: request });
}

/**
 * `POST /api/assets/clips`：网页剪藏（迭代 24）。
 *
 * 服务端要逐张下载正文里的图片，耗时远长于纯 DB 写入，所以用 import 那档超时。
 * 请求头从 sw 内存里取（D-073）：图片防盗链要靠原站 Cookie / Referer，
 * 侧栏与右键都拿不到，只有这里有一份。
 */
export async function createClip(
  request: CreateClipRequest,
  requestUrl?: string,
): Promise<ApiReply<CreateClipResult>> {
  const target = requestUrl ?? request.url;
  const captured = getRequestHeaders(target);
  const enriched: CreateClipRequest = {
    ...request,
    cookie: await resolveCookie(target, request.cookie, captured?.cookie),
    user_agent: captured?.userAgent ?? request.user_agent,
  };
  return call<CreateClipResult>(ASSET_CLIPS_PATH, {
    method: "POST",
    body: enriched,
    timeoutMs: IMPORT_TIMEOUT_MS,
  });
}

/**
 * `POST /api/assets/screenshots`：上传截图 PNG（迭代 25）。
 *
 * 元信息走 query、字节走 body：自定义请求头会多一次 preflight，而标题这类
 * 短文本塞 query 完全够用（服务端只拿它起文件名，长度也有上限）。
 */
export function createScreenshot(
  blob: Blob,
  query: ScreenshotQuery,
): Promise<ApiReply<ScreenshotResult>> {
  const params = new URLSearchParams();
  if (query.page_url) {
    params.set("page_url", query.page_url);
  }
  if (query.title) {
    params.set("title", query.title);
  }
  params.set("kind", query.kind);

  return call<ScreenshotResult>(`${ASSET_SCREENSHOTS_PATH}?${params.toString()}`, {
    method: "POST",
    raw: blob,
    contentType: "image/png",
    // 服务端要落盘 + 算哈希 + 生成缩略图任务，给到导入那一档超时。
    timeoutMs: IMPORT_TIMEOUT_MS,
  });
}
