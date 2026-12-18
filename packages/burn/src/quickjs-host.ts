/**
 * QuickJS 宿主实现（打包进 script/runtime.js 的核心侧）。
 *
 * 宿主能力全部通过 Rust 注入的单个异步桥 `__host_call(type, payloadJson)` 调用：
 *
 *   __host_call(type: string, payloadJson: string): Promise<string>
 *     type = "request"      payload { url, method, headers, body?, bodyBase64?, timeout?, credentials?, redirect? }
 *                           result  { status, statusText?, headers, body(base64), url? }
 *     type = "webget"       payload { url, options?: { wait? } }
 *                           result  { html, url?, cookies? }
 *     type = "set_cookie"   payload { cookie }
 *
 * 另有同步随机源 `__host_random_bytes(n): number[]`（randomBytes 需要同步 API，单独注入）。
 */
import {
  Burn,
  BurnError,
  BurnErrorCodes,
  type BurnHost,
  type HostRawRequest,
  type HostRawResponse,
  type HostWebGetResult,
} from "./burn"

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

/** 纯 JS base64 解码：QuickJS 没有 atob，不能依赖宿主。 */
function base64ToBytes(input: string): Uint8Array {
  const clean = String(input ?? "").replace(/[\r\n\s=]/g, "")
  const out: number[] = []
  let acc = 0
  let bits = 0
  for (let i = 0; i < clean.length; i++) {
    const idx = B64.indexOf(clean.charAt(i))
    if (idx < 0) continue
    acc = (acc << 6) | idx
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((acc >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

/** 纯 JS base64 编码：请求体为二进制时使用。 */
function bytesToBase64(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    const n = (b0 << 16) | (b1 << 8) | b2
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    out += i + 1 < bytes.length ? B64.charAt((n >> 6) & 63) : "="
    out += i + 2 < bytes.length ? B64.charAt(n & 63) : "="
  }
  return out
}

/** 跨调用共享的 cookie（webget / onCookieChange 更新，实例化时注入）。 */
let sharedCookie = ""

/** 调宿主单桥；桥未注入时给出明确错误而不是 undefined 崩溃。 */
function call(type: string, payload: unknown): Promise<string> {
  const fn = (globalThis as any).__host_call
  if (typeof fn !== "function") {
    return Promise.reject(
      new BurnError({
        code: "unknown",
        message: `宿主桥接 __host_call 不可用（type=${type}）`,
      })
    )
  }
  return Promise.resolve(fn(type, JSON.stringify(payload ?? {})))
}

type WireRequest = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  bodyBase64?: boolean
  timeout?: number
  credentials?: string
  redirect?: string
}

type WireResponse = {
  status: number
  statusText?: string
  headers?: Record<string, string | string[]>
  body?: string
  url?: string
}

/** 基于单桥的 QuickJS 宿主实现。 */
export function createQuickjsHost(): BurnHost {
  const randomFn = (globalThis as any).__host_random_bytes
  return {
    async request(req: HostRawRequest): Promise<HostRawResponse> {
      const wire: WireRequest = {
        url: req.url,
        method: req.method,
        headers: req.headers ?? {},
        timeout: req.timeout,
        credentials: req.credentials,
        redirect: req.redirect,
      }
      if (typeof req.body === "string") {
        wire.body = req.body
      } else if (req.body instanceof Uint8Array) {
        wire.body = bytesToBase64(req.body)
        wire.bodyBase64 = true
      }

      const text = await call("request", wire)
      const parsed = JSON.parse(text) as WireResponse
      return {
        status: parsed.status,
        statusText: parsed.statusText,
        headers: parsed.headers ?? {},
        body: base64ToBytes(parsed.body ?? ""),
        url: parsed.url,
      }
    },

    async webget(
      url: string,
      opts?: { wait?: number }
    ): Promise<HostWebGetResult> {
      const text = await call("webget", { url, options: opts ?? {} })
      const parsed = JSON.parse(text) as HostWebGetResult
      if (parsed.cookies) sharedCookie = parsed.cookies
      return parsed
    },

    onCookieChange(cookie: string): void {
      sharedCookie = cookie
      void call("set_cookie", { cookie }).catch(() => {})
    },

    randomBytes:
      typeof randomFn === "function"
        ? (n: number) => new Uint8Array(randomFn(n))
        : undefined,

    logger: {
      debug: (...args: any[]) => console.log("[burn]", ...args),
      warn: (...args: any[]) => console.warn("[burn]", ...args),
      error: (...args: any[]) => console.error("[burn]", ...args),
    },
  }
}

/**
 * 迭代式 JSON.stringify：章节列表等大结果在 QuickJS 里递归 stringify 容易爆栈。
 */
export function stringify(root: unknown): string {
  const out: string[] = []
  const active = new Set<object>()
  type Frame =
    | { t: "val"; v: unknown }
    | { t: "lit"; s: string }
    | { t: "leave"; v: object }
  const stack: Frame[] = [{ t: "val", v: root }]

  while (stack.length) {
    const f = stack.pop()!
    if (f.t === "lit") {
      out.push(f.s)
      continue
    }
    if (f.t === "leave") {
      active.delete(f.v)
      continue
    }
    const v = f.v
    if (v === null || v === undefined) {
      out.push("null")
      continue
    }
    const tv = typeof v
    if (tv === "string") {
      out.push(JSON.stringify(v))
      continue
    }
    if (tv === "number") {
      out.push(Number.isFinite(v as number) ? String(v) : "null")
      continue
    }
    if (tv === "boolean") {
      out.push(v ? "true" : "false")
      continue
    }
    if (tv === "bigint") {
      throw new TypeError("Do not know how to serialize a BigInt")
    }
    if (tv === "function" || tv === "symbol") {
      out.push("null")
      continue
    }

    const obj = v as any
    if (active.has(obj)) {
      throw new TypeError("Converting circular structure to JSON")
    }
    if (typeof obj.toJSON === "function") {
      stack.push({ t: "val", v: obj.toJSON() })
      continue
    }

    active.add(obj)
    stack.push({ t: "leave", v: obj })
    if (Array.isArray(obj)) {
      out.push("[")
      stack.push({ t: "lit", s: "]" })
      for (let i = obj.length - 1; i >= 0; i--) {
        stack.push({ t: "val", v: obj[i] })
        if (i > 0) stack.push({ t: "lit", s: "," })
      }
    } else {
      out.push("{")
      stack.push({ t: "lit", s: "}" })
      const keys = Object.keys(obj).filter((k) => {
        const x = obj[k]
        return (
          x !== undefined && typeof x !== "function" && typeof x !== "symbol"
        )
      })
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i]
        stack.push({ t: "val", v: obj[k] })
        stack.push({ t: "lit", s: `${JSON.stringify(k)}:` })
        if (i > 0) stack.push({ t: "lit", s: "," })
      }
    }
  }
  return out.join("")
}

/**
 * 安装全局运行环境（runtime.js 入口调用一次）：
 * - 暴露 Burn 基类 / 错误类型给独立站点脚本（`class Brun extends Burn`）；
 * - 暴露默认宿主与实例工厂（Rust 直接构造站点实例）；
 * - 暴露 `__BURN_CALL__` 统一调用入口（结果走迭代 stringify）。
 */
export function installQuickjsRuntime(): void {
  const g = globalThis as any
  g.Burn = Burn
  g.BurnError = BurnError
  g.BurnErrorCodes = BurnErrorCodes
  g.__BURN_DEFAULT_HOST__ = createQuickjsHost()
  // 站点脚本类名被 Rust 重命名为唯一名后，用它构造实例（带上共享 cookie）。
  g.__BURN_CREATE__ = (Ctor: any) =>
    new Ctor({ cookie: sharedCookie || undefined })
  g.stringify = stringify
  // Rust 传进来一个返回 Promise 的 thunk，结果统一编码为 JSON 文本返回。
  g.__BURN_CALL__ = async (thunk: () => unknown): Promise<string> =>
    stringify(await thunk())
}
