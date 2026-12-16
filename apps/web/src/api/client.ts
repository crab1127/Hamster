import { i18n, translate } from "@/i18n";
import { invoke } from "@tauri-apps/api/core";
import { authHeaders, clearAuthToken } from "@/lib/authToken";
import { isTauri } from "@/lib/env";
import { libraryPrefix } from "@/store/libraryStore";
import type { ErrorResponse } from "./types";

let baseUrlPromise: Promise<string> | undefined;

/**
 * 跨库共享的接口：**不能**带库前缀。
 *
 * 硬编码白名单（与 `apps/server/src/router.rs` 里不带 `{library_id}` 的那组路由对应）。
 * 新增全局路由必须同步这里，否则请求会被拼成 `/{lib}/api/...` 而 404——
 * 和「新增 HTTP 方法要同步 allow_methods」是同一类坑。
 */
const GLOBAL_PATHS = [
  "/api/health",
  "/api/auth",
  "/api/libraries",
  "/api/models",
  "/api/tools",
  "/api/collect",
  "/api/downloads",
  "/api/tasks",
  "/api/notifications",
  "/api/settings",
  // 进程级广播：不绑某个库，前端单例 EventSource 走裸路径。
  "/api/events",
];

function isGlobalPath(path: string): boolean {
  return GLOBAL_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * 给库内请求补上 `/{library_id}` 前缀；全局接口原样返回。
 *
 * `libraryIdOverride` 供「设置页管理任意库」这类场景显式指定目标库：
 * - 省略（默认）：走 `libraryPrefix()`，即地址栏库或上次打开的库；
 * - 传字符串：强制用这个库（设置页的库选择器）；
 * - 传 `null`：强制无前缀（落默认库）。
 * 全局路径始终原样返回，不受覆盖影响。
 */
export function withLibrary(path: string, libraryIdOverride?: string | null): string {
  if (isGlobalPath(path)) {
    return path;
  }
  const prefix =
    libraryIdOverride === undefined
      ? libraryPrefix()
      : libraryIdOverride
        ? `/${encodeURIComponent(libraryIdOverride)}`
        : "";
  return `${prefix}${path}`;
}

/** 服务端返回的统一错误体。`code` 用于分支，`message` 可直接展示。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: string;

  constructor(status: number, code: string, message: string, details?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Tauri 里地址由壳进程分配（随机端口），浏览器里走 Vite proxy 或 VITE_API_BASE_URL。
 * 前端不关心服务端是内嵌的还是独立部署的。
 */
export function getApiBaseUrl(): Promise<string> {
  if (!baseUrlPromise) {
    baseUrlPromise = (
      isTauri()
        ? invoke<string>("get_server_url")
        : Promise.resolve(import.meta.env.VITE_API_BASE_URL ?? "")
    ).then((url) => url.replace(/\/+$/, ""));
  }
  return baseUrlPromise;
}

export type QueryValue = string | number | boolean | null | undefined;

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** 对象会被 JSON.stringify；DELETE 一般不传。 */
  body?: unknown;
  /** undefined / null / 空串会被跳过，数字与布尔照原样转字符串。 */
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
  /** 显式指定目标库；设置页跨库管理时用。省略则走地址栏 / 上次打开的库。 */
  libraryId?: string | null;
}

function buildQueryString(query?: Record<string, QueryValue>): string {
  if (!query) {
    return "";
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    params.set(key, String(value));
  }
  const rendered = params.toString();
  return rendered ? `?${rendered}` : "";
}

/** 已知错误码优先用本地化文案；未知码保留服务端原始 message，避免丢掉排查信息。 */
function localizedErrorMessage(code: string, fallback: string): string {
  const key = `errors.${code}`;
  return i18n.exists(key, { ns: "app" }) ? i18n.t(key, { ns: "app" }) : fallback;
}

async function toApiError(response: Response): Promise<ApiError> {
  let code = `HTTP_${response.status}`;
  let message = translate("请求失败（{{p0}}）", { p0: response.status });
  let serverMessage: string | undefined;
  let details: string | undefined;
  try {
    const payload = (await response.json()) as ErrorResponse;
    if (payload.error?.code) {
      code = payload.error.code;
    }
    serverMessage = payload.error?.message;
    details = payload.error?.details;
  } catch {
    // 非 JSON 错误体（例如代理层 502），保留默认文案。
  }
  message = localizedErrorMessage(code, serverMessage ?? message);
  return new ApiError(response.status, code, message, details);
}

/** 401 时清掉本地口令，下一轮 AuthGate / 重试会重新要口令。 */
function rememberUnauthorized(error: ApiError): void {
  if (error.status === 401 || error.code === "UNAUTHORIZED") {
    clearAuthToken();
  }
}

/** 统一请求入口：自动拼 query、序列化 body、解析 `ErrorResponse`、处理 204。 */
export async function apiFetch<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const baseUrl = await getApiBaseUrl();
  const headers: Record<string, string> = { ...authHeaders() };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(
    `${baseUrl}${withLibrary(path, options.libraryId)}${buildQueryString(options.query)}`,
    {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
      credentials: "same-origin",
    },
  );

  if (!response.ok) {
    const error = await toApiError(response);
    rememberUnauthorized(error);
    throw error;
  }
  // 204 / 202 等无 body 的接口（删除、异步安装）没有 JSON 可解析。
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength === "0") {
    return undefined as T;
  }
  // 部分网关不带 Content-Length；空体时 json() 会抛 Unexpected end of JSON input。
  const text = await response.text();
  if (!text.trim()) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

/** 原始 body 上传（截图 PNG 等）；`contentType` 默认 `application/octet-stream`。 */
export async function apiFetchRaw<T>(
  path: string,
  options: {
    method?: "POST" | "PUT";
    body: Blob | ArrayBuffer | Uint8Array;
    contentType?: string;
    query?: Record<string, QueryValue>;
    signal?: AbortSignal;
  },
): Promise<T> {
  const baseUrl = await getApiBaseUrl();
  const response = await fetch(`${baseUrl}${withLibrary(path)}${buildQueryString(options.query)}`, {
    method: options.method ?? "POST",
    headers: {
      ...authHeaders(),
      "Content-Type": options.contentType ?? "application/octet-stream",
    },
    body: options.body as BodyInit,
    signal: options.signal,
    credentials: "same-origin",
  });
  if (!response.ok) {
    const error = await toApiError(response);
    rememberUnauthorized(error);
    throw error;
  }
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }
  const text = await response.text();
  if (!text.trim()) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}
