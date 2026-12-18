/**
 * 纯类型定义（无运行时依赖）。
 */

export interface RequestHeaders {
  Referer?: string
  Accept?: string
  Cookie?: string
  "Accept-Encoding"?: string
  Connection?: string
  "User-Agent"?: string
  [key: string]: string | undefined
}

export type RequestParams = Record<
  string,
  string | number | boolean | null | undefined
>
export type RequestData = any
export type Method =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "HEAD"
  | "DELETE"
  | "OPTIONS"
  | "TRACE"
  | "get"
  | "post"
  | "put"
  | "patch"
  | "head"
  | "delete"
  | "options"
  | "trace"

export type ResponseType = "json" | "text" | "arrayBuffer" | "blob"

export interface RequestOptions {
  method?: Method
  headers?: RequestHeaders
  params?: RequestParams
  data?: RequestData
  cookie?: string
  responseType?: ResponseType
  timeout?: number
  maxRetries?: number
  /** fetch 语义：skip/use 都不支持时的降级由宿主决定 */
  credentials?: RequestCredentials
  redirect?: RequestRedirect
  /** 子类 getCookie 内调 request 时必须传 true，避免死锁 */
  skipCookieRefresh?: boolean
}

export interface HttpResponse<T = any> {
  ok: boolean
  status: number
  statusText: string
  /** 普通对象形态，避免 QuickJS 无 Headers 的问题 */
  headers: Record<string, string>
  /** 原始 set-cookie 列表 */
  setCookies: string[]
  data: T
  /** 原始字节，调试用 */
  rawBody: Uint8Array
  url: string
}

export interface Category {
  label: string
  value: string | number
  children: { label: string; value: string | number; code?: string }[]
}

export interface ParseUrlParams {
  url: string
  id: string
  [key: string]: string
}

export interface ParsedUrl {
  protocol: string
  host: string
  pathname: string
  origin: string
  href: string
  hash: string
  port: string
  search: string
  searchParam: { [key: string]: unknown }
}

export interface Rule {
  title: string
  api: string
  getParams: (url: string) => ParseUrlParams | null
}

export interface ExtractOpts {
  catalogue?: boolean
  cookie?: string
  userAgent?: string
  referer?: string
  rss?: boolean
}

export interface Part {
  id?: number
  title: string
  url: string
  duration?: number
  size?: number
  ext?: string
  isVip?: string
}

export interface Stream {
  id: string
  quality: string
  parts?: Part[]
  size?: number
  width?: number
  height?: number
  ext?: string
  url?: string
  needMux?: boolean
}

export type ExtractorDataType =
  | "live"
  | "novel"
  | "comic"
  | "movie"
  | "tingshu"
  | "music"
export type Streams = { [key: string]: Stream }

export interface ExtractorListItem {
  gid: string
  site: string
  siteName: string
  siteUrl: string
  title: string
  url: string
  type: string
  thumb: string
  author?: string
  kind?: string
  wordCount?: string
  lastChapter?: string
  intro?: string
  duration?: number
  createTime?: number
}

export interface ExtractorDetail extends ExtractorListItem {
  isLive?: boolean
  size?: number
  ext?: string
  api?: string
  hasSlice?: boolean
  localpath?: string
  streamId?: string
  streams?: Streams
  captions?: any
  tocList?: any[]
}

export type ExtractorData = ExtractorDetail

export interface RssSubscribe {
  title: string
  link: string
  source: string
  thumb?: string
  description?: string
  mode?: "video" | "audio" | "info" | ""
  type: "burn"
  openTarget?: "local" | "fullContent" | "webpage"
  interval?: number
  items: RssPost[]
}

export type RssListMeta = Partial<
  Pick<
    RssSubscribe,
    | "title"
    | "link"
    | "source"
    | "thumb"
    | "description"
    | "mode"
    | "openTarget"
    | "interval"
  >
>

export interface RssPost {
  source: string
  title: string
  author: string
  link: string
  thumb: string
  mode?: "video" | "audio" | "info" | ""
  description: string
  content: string
  pubDate: string
}
