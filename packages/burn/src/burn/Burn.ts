/**
 * Burn 爬虫基类 — 兼容 Node 与 Rust QuickJS 双运行时
 *
 * 运行时差异通过 BurnHost 抽象：
 * - Node：默认内置 fetch 实现，webget 用 puppeteer-core
 * - QuickJS：所有能力由宿主注入（request / webget / getCookie 等）
 */
import crypto from "crypto-js"
import URL from "url-parse"
import qs from "qs"
import { XMLParser } from "fast-xml-parser"
import { parse, NodeType, HTMLElement, type Node } from "node-html-parser"
import { IS_NODE } from "./runtime"
import { BurnError, BurnErrorCodes } from "./errors"
import { RateLimiter } from "./limiter"
import { decodeBytes } from "./charset"
import { nodeFetchAdapter, loadPuppeteer } from "./node-host"
import { asArray, textOf, pickAtomLink, pickEnclosureOrMedia } from "./rss"
import type {
  Category,
  ExtractOpts,
  ExtractorDetail,
  ExtractorListItem,
  HttpResponse,
  ParsedUrl,
  RequestHeaders,
  RequestOptions,
  RequestParams,
  ResponseType,
  RssListMeta,
  RssPost,
  RssSubscribe,
  Rule,
} from "./types"
import type { BurnHost, HostWebGetResult } from "./host"

export abstract class Burn {
  md5 = (data: string) => crypto.MD5(data).toString()
  qs = qs
  crypto = crypto
  cookie = ""

  protected header: RequestHeaders = {}

  private defaultHeader: RequestHeaders = {
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
    Connection: "keep-alive",
    "Accept-Encoding": "gzip, deflate, br, zstd",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  }

  private _site = ""
  private _siteInited = false

  protected get site(): string {
    if (!this._siteInited) this.initIdentify()
    return this._site
  }
  protected set site(v: string) {
    this._site = v
    this._siteInited = true
  }

  protected abstract siteName: string
  protected siteUrl: string = ""
  protected abstract type: string
  protected abstract ruleList: Rule[]
  protected rssList: Rule[] = []
  protected quality: string[] | number[] = []

  /* ---------------- 可调参数 ---------------- */

  protected timeout = 30000
  protected maxRetries = 2
  protected retryBaseDelay = 500
  protected retryMaxDelay = 5000
  protected maxConcurrent = 4
  protected qps = 3
  protected docCacheMax = 16

  /* ---------------- 宿主 ---------------- */

  protected readonly host: BurnHost

  private _limiter?: RateLimiter
  private _cookiePromise?: Promise<void>
  private _docCache = new Map<string, HTMLElement>()
  private _puppeteerBrowser: any = null

  private get limiter(): RateLimiter {
    if (!this._limiter) {
      this._limiter = new RateLimiter({
        maxConcurrent: this.maxConcurrent,
        qps: this.qps,
      })
    }
    return this._limiter
  }

  protected assetsTypeList = {
    live: "live",
    novel: "novel",
    comic: "comic",
    movie: "movie",
    music: "music",
    audio: "audio",
    video: "video",
  }

  protected errorList = BurnErrorCodes

  constructor(data?: {
    header?: RequestHeaders
    cookie?: string
    /** QuickJS 下必须传；Node 下可选 */
    host?: BurnHost
  }) {
    if (data?.cookie) this.cookie = data.cookie
    if (data?.header) this.header = data.header

    // 组装 host：优先用户传入；QuickJS 下缺省用 runtime 注入的默认宿主
    const defaultHost = IS_NODE
      ? undefined
      : ((globalThis as any).__BURN_DEFAULT_HOST__ as BurnHost | undefined)
    const userHost = data?.host ?? defaultHost
    this.host = {
      request: userHost?.request ?? nodeFetchAdapter,
      webget: userHost?.webget,
      onCookieChange: userHost?.onCookieChange,
      randomBytes: userHost?.randomBytes,
      logger: userHost?.logger,
    }

    // 运行时自检：QuickJS 必须由宿主提供 request
    if (!IS_NODE && !userHost?.request) {
      throw new BurnError({
        code: "unknown",
        message:
          "Running in non-Node runtime but no BurnHost.request provided. " +
          "Rust QuickJS host must inject request/webget.",
      })
    }
  }

  initIdentify(): void {
    if (this._siteInited || !this.siteUrl) return
    try {
      const u = new URL(this.siteUrl)
      const parts = u.hostname.split(".")
      this._site =
        parts.length >= 2 ? `${parts.at(-2)}.${parts.at(-1)}` : u.hostname
      this._siteInited = true
    } catch {
      // invalid
    }
  }

  /* ---------------------------------------------------------------------
   * 抽象方法
   * --------------------------------------------------------------------- */

  abstract search(
    key: string,
    page?: number,
    filter?: any
  ): Promise<ExtractorListItem[] | null>

  getTagList(): Category[] {
    return []
  }

  latest(_page?: number, _params?: any): Promise<ExtractorListItem[] | null> {
    throw new Error("Method not implemented.")
  }

  abstract extract(
    url: string,
    ops?: ExtractOpts
  ): Promise<ExtractorDetail[] | null>

  /* ---------------------------------------------------------------------
   * HTML 抽取（文档复用）
   * --------------------------------------------------------------------- */

  getDocument(content: string): HTMLElement {
    const cache = this._docCache
    const cached = cache.get(content)
    if (cached) {
      cache.delete(content)
      cache.set(content, cached)
      return cached
    }
    const doc = parse(content)
    if (cache.size >= this.docCacheMax) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(content, doc)
    return doc
  }

  async querySelectorAll(content: string, selector: string): Promise<string[]> {
    return this.getDocument(content)
      .querySelectorAll(selector)
      .map((el) => el.outerHTML)
  }

  async getAttribute(
    content: string,
    selector: string,
    attr: string
  ): Promise<string> {
    const el = this.getDocument(content).querySelector(selector)
    return el ? this.readAttr(el, attr) : ""
  }

  async getAttributes(
    content: string,
    selector: string,
    attr: string
  ): Promise<string[]> {
    return this.getDocument(content)
      .querySelectorAll(selector)
      .map((el) => this.readAttr(el, attr))
  }

  private readAttr(el: HTMLElement, attr: string): string {
    switch (attr) {
      case "text":
        return el.text?.trim() ?? ""
      case "html":
        return el.innerHTML?.trim() ?? ""
      default:
        return el.getAttribute(attr)?.trim() ?? ""
    }
  }

  /* ---------------------------------------------------------------------
   * HTTP 层
   * --------------------------------------------------------------------- */

  protected async request<T = any>(
    url: string,
    options?: RequestOptions
  ): Promise<HttpResponse<T>> {
    this.initIdentify()

    if (!options?.skipCookieRefresh) {
      await this.ensureCookie(url)
    }

    const maxRetries = options?.maxRetries ?? this.maxRetries
    let lastErr: unknown

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await this.limiter.acquire()
      try {
        const res = await this.doRequest<T>(url, options ?? {})

        if (attempt < maxRetries && this.isRetryableStatus(res.status)) {
          await this.sleep(this.backoff(attempt))
          continue
        }
        return res
      } catch (err) {
        lastErr = err
        if (!this.isRetryableError(err) || attempt >= maxRetries) {
          throw this.wrapError(err, url)
        }
        await this.sleep(this.backoff(attempt))
      } finally {
        this.limiter.release()
      }
    }

    throw this.wrapError(lastErr, url)
  }

  /** 一次尝试：构建 HostRawRequest → host.request → 解码 → 包装 */
  private async doRequest<T>(
    url: string,
    options: RequestOptions
  ): Promise<HttpResponse<T>> {
    const {
      method = "GET",
      headers,
      params,
      data,
      cookie,
      responseType = "text",
      timeout = this.timeout,
      credentials = "include",
      redirect = "follow",
    } = options

    const finalUrl = this.appendQuery(url, params)
    const mergedHeaders = this.buildHeaders(headers, cookie)
    const finalMethod = String(method).toUpperCase()

    // body 序列化：对象 → JSON；二进制原样
    let body: string | Uint8Array | undefined
    let contentTypeSet = false
    if (finalMethod !== "GET" && finalMethod !== "HEAD" && data != null) {
      if (typeof data === "string") {
        body = data
      } else if (data instanceof Uint8Array) {
        body = data
      } else if (data instanceof ArrayBuffer) {
        body = new Uint8Array(data)
      } else {
        body = JSON.stringify(data)
        if (!mergedHeaders["Content-Type"] && !mergedHeaders["content-type"]) {
          mergedHeaders["Content-Type"] = "application/json;charset=UTF-8"
          contentTypeSet = true
        }
      }
    }
    void contentTypeSet

    // 交给宿主
    const rawRes = await this.host.request({
      url: finalUrl,
      method: finalMethod,
      headers: mergedHeaders,
      body,
      timeout,
      credentials,
      redirect,
    })

    // set-cookie 同步
    if (cookie === undefined) {
      const sc = rawRes.headers["set-cookie"]
      if (sc) {
        const list = Array.isArray(sc) ? sc : [sc]
        this.updateCookieFromResponse(list)
      }
    }

    // 统一返回的 headers 是 Record<string, string>
    const flatHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawRes.headers)) {
      flatHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v
    }
    const setCookies: string[] = []
    const sc = rawRes.headers["set-cookie"]
    if (sc) {
      for (const s of Array.isArray(sc) ? sc : [sc]) setCookies.push(s)
    }

    // 解析 body
    const parsed = this.parseBody<T>(
      rawRes.body,
      flatHeaders["content-type"] ?? "",
      responseType
    )

    return {
      ok: rawRes.status >= 200 && rawRes.status < 300,
      status: rawRes.status,
      statusText: rawRes.statusText ?? "",
      headers: flatHeaders,
      setCookies,
      data: parsed,
      rawBody: rawRes.body,
      url: rawRes.url ?? finalUrl,
    }
  }

  private parseBody<T>(
    body: Uint8Array,
    contentType: string,
    responseType: ResponseType
  ): T {
    switch (responseType) {
      case "arrayBuffer":
        return body as unknown as T
      case "blob":
        // QuickJS 无 Blob；Node 也很少用 —— 直接给 Uint8Array
        return body as unknown as T
      case "json": {
        const text = decodeBytes(body, contentType)
        try {
          return JSON.parse(text) as T
        } catch (err) {
          throw new BurnError({
            code: "bodyParseFailed",
            message: `JSON parse failed: ${text.slice(0, 200)}`,
            raw: err,
          })
        }
      }
      case "text":
      default:
        return decodeBytes(body, contentType) as unknown as T
    }
  }

  private appendQuery(url: string, params?: RequestParams): string {
    if (!params) return url
    const entries = Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null
    )
    if (entries.length === 0) return url

    // 不用 URLSearchParams，确保 QuickJS 缺失时也能工作
    const parts: string[] = []
    for (const [k, v] of entries) {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    }
    const qs = parts.join("&")
    return url.includes("?") ? `${url}&${qs}` : `${url}?${qs}`
  }

  private buildHeaders(
    headers?: RequestHeaders,
    cookie?: string
  ): Record<string, string> {
    const merged: RequestHeaders = {
      Referer: this.siteUrl,
      ...this.defaultHeader,
      ...this.header,
      ...headers,
    }
    const finalCookie = cookie ?? this.cookie
    if (finalCookie) merged.Cookie = finalCookie

    const result: Record<string, string> = {}
    for (const [k, v] of Object.entries(merged)) {
      if (v !== undefined && v !== null && v !== "") result[k] = String(v)
    }
    return result
  }

  private isRetryableStatus(status: number): boolean {
    return status === 408 || status === 429 || (status >= 500 && status < 600)
  }

  private isRetryableError(err: unknown): boolean {
    if (err instanceof BurnError) return err.retryable
    if (err instanceof Error) {
      if (err.name === "AbortError") return true
      if (/fetch|network|ECONN|ETIMEDOUT|ENOTFOUND/i.test(err.message))
        return true
    }
    return false
  }

  private backoff(attempt: number): number {
    const exp = Math.min(
      this.retryMaxDelay,
      this.retryBaseDelay * Math.pow(2, attempt)
    )
    return Math.floor(Math.random() * exp)
  }

  private wrapError(err: unknown, url: string): BurnError {
    if (err instanceof BurnError) return err
    if (err instanceof Error) {
      if (err.name === "AbortError") {
        return BurnError.fromCode("timeout", {
          message: `request timeout: ${url}`,
          url,
          retryable: true,
          raw: err,
        })
      }
      return new BurnError({
        code: "network",
        message: err.message,
        url,
        retryable: true,
        raw: err,
      })
    }
    return new BurnError({
      code: "unknown",
      message: String(err),
      url,
      raw: err,
    })
  }

  private updateCookieFromResponse(setCookies: string[]): void {
    if (!setCookies.length) return
    const map = new Map<string, string>()
    if (this.cookie) {
      for (const part of this.cookie.split(";")) {
        const [k, ...v] = part.trim().split("=")
        if (k) map.set(k, v.join("="))
      }
    }
    for (const sc of setCookies) {
      const [pair] = sc.split(";")
      if (!pair) continue
      const [k, ...v] = pair.trim().split("=")
      if (k) map.set(k, v.join("="))
    }
    this.cookie = Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ")
    this.host.onCookieChange?.(this.cookie)
  }

  private async ensureCookie(url?: string): Promise<void> {
    if (this._cookiePromise) {
      await this._cookiePromise
      return
    }
    this._cookiePromise = (async () => {
      try {
        await this.getCookie(url)
      } catch (err) {
        this.host.logger?.warn?.("[Burn] getCookie failed:", err)
      } finally {
        this._cookiePromise = undefined
      }
    })()
    await this._cookiePromise
  }

  /* ---------------------------------------------------------------------
   * 可覆盖钩子
   * --------------------------------------------------------------------- */

  /**
   * 子类覆盖：刷新 cookie。
   * 内部如果调 this.request()，必须传 skipCookieRefresh: true。
   */
  async getCookie(_url?: string): Promise<string> {
    return ""
  }

  /**
   * 浏览器拉取。分派逻辑：
   * - 宿主提供 webget（QuickJS）→ 走宿主
   * - Node → 懒加载 puppeteer-core
   * - 都没有 → 回退到普通 request
   */
  protected async webget(
    url: string,
    options?: { wait?: number }
  ): Promise<HostWebGetResult> {
    // 1. 宿主注入优先
    if (this.host.webget) {
      return this.host.webget(url, options)
    }

    // 2. Node + puppeteer-core
    if (IS_NODE) {
      const puppeteer = await loadPuppeteer()
      if (puppeteer) {
        return this.puppeteerWebget(puppeteer, url, options)
      }
    }

    // 3. 兜底：普通 fetch 拿 html
    const res = await this.request<string>(url, { responseType: "text" })
    return { html: res.data, url: res.url }
  }

  private async puppeteerWebget(
    puppeteer: any,
    url: string,
    options?: { wait?: number }
  ): Promise<HostWebGetResult> {
    const wait = options?.wait ?? 1500
    let browser = this._puppeteerBrowser
    let ownBrowser = false

    if (!browser) {
      const execPath = (globalThis as any).process?.env?.CHROME_PATH
      browser = await puppeteer.launch({
        headless: "new",
        executablePath: execPath,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
        ],
      })
      this._puppeteerBrowser = browser
      ownBrowser = true
    }

    const page = await browser.newPage()
    try {
      await page.setUserAgent(this.defaultHeader["User-Agent"]!)
      const extraHeaders = { ...this.header } as Record<string, string>
      delete extraHeaders["User-Agent"]
      if (Object.keys(extraHeaders).length)
        await page.setExtraHTTPHeaders(extraHeaders)
      if (this.cookie) {
        // 先把 cookie 注入到目标域
        try {
          const u = new URL(url)
          const pairs = this.cookie
            .split(";")
            .map((s) => s.trim())
            .filter(Boolean)
          const cookies = pairs.map((pair) => {
            const idx = pair.indexOf("=")
            return {
              name: pair.slice(0, idx),
              value: pair.slice(idx + 1),
              domain: u.hostname,
              path: "/",
            }
          })
          if (cookies.length) await page.setCookie(...cookies)
        } catch {
          // ignore
        }
      }

      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: this.timeout,
      })
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))

      const html: string = await page.content()
      const finalUrl: string = page.url()

      // 抓 cookie 回同步
      let cookiesStr: string | undefined
      try {
        const cookies = await page.cookies()
        if (cookies?.length) {
          cookiesStr = cookies
            .map((c: any) => `${c.name}=${c.value}`)
            .join("; ")
          this.cookie = cookiesStr || ""
          this.host.onCookieChange?.(this.cookie)
        }
      } catch {
        // ignore
      }

      return { html, url: finalUrl, cookies: cookiesStr }
    } finally {
      await page.close().catch(() => {})
      if (ownBrowser) {
        // 保持 browser 实例供复用；如需立即关闭可显式 close()
      }
    }
  }

  /** 显式关闭 puppeteer 浏览器（Node 下可选调用） */
  async close(): Promise<void> {
    if (this._puppeteerBrowser) {
      try {
        await this._puppeteerBrowser.close()
      } catch {
        // ignore
      }
      this._puppeteerBrowser = null
    }
  }

  /* ---------------------------------------------------------------------
   * 便捷方法
   * --------------------------------------------------------------------- */

  protected async get<T = any>(
    url: string,
    options?: Omit<RequestOptions, "method">
  ): Promise<HttpResponse<T>> {
    return this.request<T>(url, { ...options, method: "GET" })
  }

  protected async post<T = any>(
    url: string,
    options?: Omit<RequestOptions, "method">
  ): Promise<HttpResponse<T>> {
    return this.request<T>(url, { ...options, method: "POST" })
  }

  async getResSize(
    url: string,
    options?: Omit<RequestOptions, "method" | "responseType">
  ): Promise<number> {
    try {
      const res = await this.request(url, { ...options, method: "HEAD" })
      const len = res.headers["content-length"]
      if (!len) return 0
      const n = parseInt(len, 10)
      return Number.isFinite(n) ? n : 0
    } catch {
      return 0
    }
  }

  async getResCookie(
    url: string,
    options?: Omit<RequestOptions, "responseType">
  ): Promise<string[]> {
    const res = await this.request(url, options)
    return res.setCookies
  }

  protected async to<T, U = Error>(
    promise: Promise<T>
  ): Promise<[U | null, T]> {
    return promise
      .then<[null, T]>((data: T) => [null, data])
      .catch<[U, any]>((err: U) => [err, undefined])
  }

  /* ---------------------------------------------------------------------
   * URL 工具
   * --------------------------------------------------------------------- */

  parseUrl(url: string): ParsedUrl {
    try {
      const u = new URL(url)

      return {
        protocol: u.protocol,
        host: u.host,
        pathname: u.pathname,
        origin: u.origin,
        href: u.href,
        hash: u.hash,
        port: u.port,
        search: u.query,
        searchParam: qs.parse(u.query),
      }
    } catch (error) {
      throw error
    }
  }

  validUrl(url: string) {
    for (const item of this.ruleList) {
      const params = item.getParams(url)
      if (params?.url) {
        return { api: item.api, title: item.title, params }
      }
    }
    return null
  }

  validRss(url: string) {
    for (const item of this.rssList) {
      const params = item.getParams(url)
      if (params?.url) {
        return { api: item.api, title: item.title, params }
      }
    }
    return null
  }

  /* ---------------------------------------------------------------------
   * 杂项
   * --------------------------------------------------------------------- */

  protected getDefualtVideo(
    playList: any[],
    options: { field: string } = { field: "name" }
  ) {
    let video: any
    for (const a of this.quality) {
      video = playList.find((item) => item[options.field] === a)
      if (video) break
    }
    video ||= playList[0]
    return video
  }

  protected getRandomString(length = 16) {
    // 优先 host CSPRNG
    if (this.host.randomBytes) {
      const bytes = this.host.randomBytes(length)
      const chars =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
      let out = ""
      for (let i = 0; i < length; i++) out += chars[bytes[i] % chars.length]
      return out
    }
    // crypto-js 的随机（跨运行时）
    const wordArray = crypto.lib.WordArray.random(length)
    const hex = wordArray.toString(crypto.enc.Hex)
    const chars =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    let out = ""
    for (let i = 0; i < length; i++) {
      const b = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
      out += chars[b % chars.length]
    }
    return out
  }

  protected jsonParse(str: string) {
    return JSON.parse(str)
  }

  protected matchFindStr(
    str: string = "",
    reg: string | RegExp
  ): string | null {
    const res = str.match(reg)
    return res ? (res[1] ?? null) : null
  }

  protected padUrl(str: string): string {
    if (!str) return ""
    if (/^https?:\/\//i.test(str)) return str
    try {
      return new URL(str, this.siteUrl).href
    } catch {
      return str
    }
  }

  protected async html2Txts(html: string): Promise<string[]> {
    const doc = this.getDocument(html)
    const extractText = (node: Node): string => {
      if (node.nodeType === NodeType.TEXT_NODE) return node.textContent
      let result = ""
      if (
        node instanceof HTMLElement &&
        ["P", "DIV", "BR"].includes(node.tagName)
      )
        result += "\n"
      for (const child of node.childNodes) result += extractText(child)
      return result
    }
    return extractText(doc)
      .split("\n")
      .map((v) => this.trim(v))
      .filter((v) => v)
  }

  trim(str: string) {
    return str
      .trim()
      .replace(
        /^(&nbsp;|\u00a0|\u3000|\u200b)*|(&nbsp;|\u00a0|\u3000|\u200b)*$/g,
        ""
      )
  }

  async sleep(time: number = 1000) {
    return new Promise((resolve) => setTimeout(resolve, time))
  }

  /* ---------------------------------------------------------------------
   * RSS
   * --------------------------------------------------------------------- */

  protected typeToRssMode(): RssSubscribe["mode"] {
    if (this.type === "video") return "video"
    if (this.type === "audio" || this.type === "music") return "audio"
    return "info"
  }

  protected toRssPubDate(value?: number | string): string {
    if (value === undefined || value === null || value === "") return ""
    if (typeof value === "number") {
      const ms = value < 1e12 ? value * 1000 : value
      const d = new Date(ms)
      return Number.isNaN(d.getTime()) ? "" : d.toISOString()
    }
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? String(value) : d.toISOString()
  }

  listToRss(items: ExtractorListItem[], meta?: RssListMeta): RssSubscribe {
    const mode = meta?.mode ?? this.typeToRssMode()
    const source = meta?.source ?? this.siteName
    const posts: RssPost[] = items.map((item) => ({
      source: item.siteName || source,
      title: item.title,
      author: item.author ?? "",
      link: item.url,
      thumb: item.thumb ?? "",
      mode,
      description: item.intro ?? "",
      content: item.intro ?? "",
      pubDate: this.toRssPubDate(item.createTime),
    }))
    return {
      title: meta?.title ?? `${this.siteName} feed`,
      link: meta?.link ?? this.siteUrl,
      source,
      thumb: meta?.thumb,
      description: meta?.description,
      mode,
      type: "burn",
      openTarget: meta?.openTarget,
      interval: meta?.interval,
      items: posts,
    }
  }

  async latestAsRss(
    page?: number,
    params?: any,
    meta?: RssListMeta
  ): Promise<RssSubscribe | null> {
    const list = await this.latest(page, params)
    if (!list?.length) return null
    return this.listToRss(list, meta)
  }

  rssToList(rss: RssSubscribe): ExtractorListItem[] {
    return (rss.items || []).map((post) => {
      const createTime = post.pubDate
        ? Math.floor(new Date(post.pubDate).getTime() / 1000)
        : undefined
      return {
        gid: this.md5(`${rss.source}:${post.link || post.title}`),
        site: this.site || "rss",
        siteName: post.source || rss.source || this.siteName,
        siteUrl: this.siteUrl || rss.link || "",
        title: post.title,
        url: post.link,
        type: this.type,
        thumb: post.thumb || "",
        author: post.author,
        intro: post.description || post.content,
        createTime: Number.isFinite(createTime) ? createTime : undefined,
      }
    })
  }

  async getRss(rssUrl: string): Promise<RssSubscribe | null> {
    let res: HttpResponse<string>
    try {
      res = await this.request<string>(rssUrl, {
        method: "GET",
        responseType: "text",
        headers: {
          Accept:
            "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
          Referer: rssUrl,
        },
      })
    } catch {
      return null
    }

    const xml = typeof res.data === "string" ? res.data : String(res.data ?? "")
    if (!xml.trim()) return null

    try {
      return this.parseRssXml(xml, rssUrl)
    } catch (err) {
      this.host.logger?.error?.("parseRssXml failed:", err)
      return null
    }
  }

  protected parseRssXml(xml: string, fallbackLink = ""): RssSubscribe {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      textNodeName: "#text",
    })
    const doc = parser.parse(xml)

    if (doc?.rss?.channel) {
      const channel = doc.rss.channel
      const rawItems = asArray(channel.item)
      const mode = this.typeToRssMode()
      return {
        title: textOf(channel.title) || this.siteName,
        link: textOf(channel.link) || fallbackLink,
        source: this.siteName,
        description: textOf(channel.description),
        thumb: pickEnclosureOrMedia(channel) || undefined,
        mode,
        type: "burn",
        items: rawItems.map((it: any) => ({
          source: this.siteName,
          title: textOf(it.title),
          author: textOf(it.author) || textOf(it["dc:creator"]) || "",
          link: textOf(it.link) || pickAtomLink(it.link) || "",
          thumb: pickEnclosureOrMedia(it) || "",
          mode,
          description: textOf(it.description) || "",
          content:
            textOf(it["content:encoded"]) ||
            textOf(it.content) ||
            textOf(it.description) ||
            "",
          pubDate: this.toRssPubDate(
            textOf(it.pubDate) || textOf(it.published) || ""
          ),
        })),
      }
    }

    if (doc?.feed) {
      const feed = doc.feed
      const rawEntries = asArray(feed.entry)
      const mode = this.typeToRssMode()
      const feedLink = pickAtomLink(feed.link) || fallbackLink
      return {
        title: textOf(feed.title) || this.siteName,
        link: feedLink,
        source: this.siteName,
        description: textOf(feed.subtitle) || textOf(feed.summary),
        mode,
        type: "burn",
        items: rawEntries.map((it: any) => {
          const authorNode = it.author
          const authorName =
            typeof authorNode === "object"
              ? textOf(authorNode?.name)
              : textOf(authorNode)
          return {
            source: this.siteName,
            title: textOf(it.title),
            author: authorName || "",
            link: pickAtomLink(it.link) || textOf(it.id) || "",
            thumb: pickEnclosureOrMedia(it) || "",
            mode,
            description: textOf(it.summary) || "",
            content: textOf(it.content) || textOf(it.summary) || "",
            pubDate: this.toRssPubDate(
              textOf(it.updated) || textOf(it.published) || ""
            ),
          }
        }),
      }
    }

    throw BurnError.fromCode("bodyParseFailed")
  }
}
