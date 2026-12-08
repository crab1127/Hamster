import {
  API_TIMEOUT_MS,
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
  ImportUrlRequest,
  ImportUrlResult,
  ProbeRequest,
  ProbeResult,
} from "@/shared/messages";
import { connectServer } from "@/shared/server";
import { getRequestHeaders } from "./network";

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

type FetchInit = { method: "GET" | "POST"; body?: unknown; timeoutMs?: number };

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
      return failure("OFFLINE", "未连接 MediaForge 服务端", null);
    }
    baseUrl = server.baseUrl;
  } catch (error) {
    return failure("OFFLINE", errorText(error), null);
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: init.method,
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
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
    const body = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    return failure(
      body?.code ?? `HTTP_${response.status}`,
      body?.message ?? `服务端返回 HTTP ${response.status}`,
      response.status,
    );
  }

  if (payload === null) {
    return failure("BAD_RESPONSE", "服务端返回的不是 JSON", response.status);
  }
  return { ok: true, data: payload as T };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `POST /api/import/url`：同步下载一张远程图片并入库。 */
export function importUrl(
  request: ImportUrlRequest,
  requestUrl?: string,
): Promise<ApiReply<ImportUrlResult>> {
  // 原站请求头只在这里补：侧栏 / React state 里始终没有 cookie。
  // 页面地址作为 referer 兜底（D-071），抓到原请求 referer 时优先用它绕防盗链。
  // B 站封面入库地址是 WebP，但浏览器实际请求的是 AVIF——请求头得按后者查。
  const captured = getRequestHeaders(requestUrl ?? request.url);
  const enriched: ImportUrlRequest = {
    ...request,
    referer: captured?.referer ?? request.referer,
    cookie: captured?.cookie ?? undefined,
    user_agent: captured?.userAgent ?? undefined,
  };
  return call<ImportUrlResult>(IMPORT_URL_PATH, {
    method: "POST",
    body: enriched,
    // 服务端要先把整张图下载完再解析魔数，慢站需要更长的窗口。
    timeoutMs: IMPORT_TIMEOUT_MS,
  });
}

/** `POST /api/collect/tasks`：把整页 / 直链交给 yt-dlp 建下载任务。 */
export function createCollect(request: CollectCreateRequest): Promise<ApiReply<CollectTaskView>> {
  return call<CollectTaskView>(COLLECT_TASKS_PATH, { method: "POST", body: request });
}

/** `GET /api/collect/tasks`：按 id 找任务进度（服务端没有单条查询接口）。 */
export function listCollect(): Promise<ApiReply<CollectTaskView[]>> {
  return call<CollectTaskView[]>(COLLECT_TASKS_PATH, { method: "GET" });
}

/**
 * `POST /api/collect/probe`：解析一个链接（yt-dlp `-J`），返回类型 / 标题 / 可选格式。
 *
 * 与 import 一样，把原站请求头补上：B 站这类站点不带 Referer 会直接 403，
 * 而拖进来的链接多半正是从那个页面复制的。请求头按被解析的地址查。
 */
export function probeUrl(request: ProbeRequest): Promise<ApiReply<ProbeResult>> {
  const captured = getRequestHeaders(request.url);
  const enriched: ProbeRequest = {
    ...request,
    referer: request.referer ?? captured?.referer ?? undefined,
    cookie: request.cookie ?? captured?.cookie ?? undefined,
    user_agent: request.user_agent ?? captured?.userAgent ?? undefined,
  };
  return call<ProbeResult>(COLLECT_PROBE_PATH, {
    method: "POST",
    body: enriched,
    // 服务端上限 30s（跑一次 yt-dlp），这边给足余量。
    timeoutMs: PROBE_TIMEOUT_MS,
  });
}
