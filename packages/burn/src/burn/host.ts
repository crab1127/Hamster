/**
 * 一次原始 HTTP 请求。宿主实现，返回已解析的响应。
 * `body` 是字符串或二进制（Uint8Array）；`headers` 是普通对象。
 */
export interface HostRawRequest {
  url: string
  method: string
  headers: Record<string, string>
  body?: string | Uint8Array
  timeout?: number
  credentials?: string
  redirect?: string
}

export interface HostRawResponse {
  status: number
  statusText?: string
  /** 小写 header → 值；多值用数组 */
  headers: Record<string, string | string[]>
  /** 原始字节，由基类按 responseType 解码 */
  body: Uint8Array
  url?: string
}

/** 浏览器拉取结果（webget 用） */
export interface HostWebGetResult {
  html: string
  url?: string
  /** 抓包得到的 cookie（可选，用于同步 this.cookie） */
  cookies?: string
}

/**
 * 宿主能力集合。
 * - Node：不传时用内置实现
 * - QuickJS：必须传，所有字段都应有实现
 */
export interface BurnHost {
  /** 原始 HTTP 请求（必须） */
  request: (req: HostRawRequest) => Promise<HostRawResponse>
  /** 浏览器拉取（webget 用）；QuickJS 下宿主实现 */
  webget?: (
    url: string,
    options?: { wait?: number }
  ) => Promise<HostWebGetResult>
  /** 可选的 cookie 持久化回调：基类更新 cookie 后通知宿主 */
  onCookieChange?: (cookie: string) => void
  /** 可选的 CSPRNG：返回 length 字节随机数 */
  randomBytes?: (length: number) => Uint8Array
  /** 可选 logger */
  logger?: {
    debug?: (...args: any[]) => void
    warn?: (...args: any[]) => void
    error?: (...args: any[]) => void
  }
}
