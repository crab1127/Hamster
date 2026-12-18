/**
 * Node 运行时适配：fetch 请求适配器 + puppeteer 懒加载。
 */
import { CAP, IS_NODE } from "./runtime"
import { BurnError } from "./errors"
import type { HostRawRequest, HostRawResponse } from "./host"

/** 把 Node 全局 fetch 包成 HostRawRequest → HostRawResponse */
export async function nodeFetchAdapter(
  req: HostRawRequest
): Promise<HostRawResponse> {
  if (!CAP.fetch) {
    throw new BurnError({
      code: "network",
      message:
        "fetch is not available in this runtime; provide BurnHost.request",
      url: req.url,
      retryable: false,
    })
  }

  const controller = CAP.abort ? new AbortController() : undefined
  const timer =
    req.timeout && req.timeout > 0 && controller
      ? setTimeout(() => controller.abort(), req.timeout)
      : null

  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body as any,
      signal: controller?.signal,
      credentials: req.credentials as any,
      redirect: req.redirect as any,
    })

    const buf = new Uint8Array(await res.arrayBuffer())

    // 收集 headers
    const headers: Record<string, string | string[]> = {}
    if (res.headers && typeof (res.headers as any).forEach === "function") {
      ;(res.headers as any).forEach((value: string, key: string) => {
        headers[key.toLowerCase()] = value
      })
    }

    // set-cookie
    const headersAny = res.headers as any
    let setCookies: string[] = []
    if (typeof headersAny.getSetCookie === "function") {
      setCookies = headersAny.getSetCookie()
    } else {
      const single = res.headers.get("set-cookie")
      if (single) setCookies = [single]
    }
    if (setCookies.length) headers["set-cookie"] = setCookies

    return {
      status: res.status,
      statusText: res.statusText,
      headers,
      body: buf,
      url: res.url,
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

let _puppeteerLoadAttempted = false
let _puppeteer: any = null

/** Node 下懒加载 puppeteer-core（QuickJS 下直接跳过，不影响） */
export async function loadPuppeteer(): Promise<any | null> {
  if (!IS_NODE) return null
  if (_puppeteerLoadAttempted) return _puppeteer
  _puppeteerLoadAttempted = true
  try {
    // 用动态 import 避免 QuickJS 打包时静态解析失败
    // @ts-ignore 可选依赖
    const mod = await import("puppeteer-core")
    _puppeteer = (mod as any).default ?? mod
    return _puppeteer
  } catch (err) {
    _puppeteer = null
    return null
  }
}
