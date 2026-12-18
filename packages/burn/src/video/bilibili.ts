/**
 * Bilibili 视频站点：latest / search / extract 走官方 JSON API。
 *
 * Cookie 策略对齐 bilibili-mcp-js：先打首页拿 buvid 等，再带 Cookie 调接口。
 * 列表返回 ExtractorListItem；详情返回 ExtractorDetail（含分 P streams）。
 */

import {
  Burn,
  type ExtractOpts,
  type ExtractorDetail,
  type ExtractorListItem,
  type Rule,
} from "../burn"

const API_WEB = "https://api.bilibili.com/x/web-interface"

/** B 站列表/详情条目上常用字段（接口字段名不完全一致，这里做宽松映射） */
type BiliItem = {
  bvid?: string
  aid?: number | string
  title?: string
  desc?: string
  description?: string
  pic?: string
  duration?: number | string
  pubdate?: number
  arcurl?: string
  author?: string
  owner?: { mid?: number; name?: string; face?: string }
  pages?: Array<{
    cid: number
    page: number
    part: string
    duration: number
  }>
}

export class Biilibili extends Burn {
  siteName = "bilibili"
  siteUrl = "https://www.bilibili.com"
  type = this.assetsTypeList.video

  /** BV / AV 详情页规则；extract 经 validUrl 分流 */
  ruleList: Rule[] = [
    {
      title: "BV 视频",
      api: "bv",
      getParams: (url) => {
        const m = url.match(/\/video\/(BV[\w]+)/i)
        if (!m) return null
        return { url, id: m[1], bvid: m[1] }
      },
    },
    {
      title: "AV 视频",
      api: "av",
      getParams: (url) => {
        const m =
          url.match(/\/video\/av(\d+)/i) ||
          url.match(/[?&]aid=(\d+)/i) ||
          url.match(/^av(\d+)$/i)
        if (!m) return null
        return { url, id: m[1], aid: m[1] }
      },
    },
  ]

  /**
   * 访问首页收集 set-cookie；有缓存则直接返回，避免 request → getCookie 死循环。
   * 这里必须直调 axios，不能走 this.request / this.get。
   */

  /** // 或 http 封面统一成 https，再经 padUrl 兜底 */
  private fixUrl(raw: string): string {
    if (!raw) return ""
    let u = raw
    if (u.startsWith("//")) u = `https:${u}`
    u = u.replace(/^http:\/\//, "https://")
    return this.padUrl(u)
  }

  /** 搜索结果标题常带 <em> 高亮，列表展示前去掉 */
  private stripEm(title: string): string {
    return (title || "").replace(/<\/?em[^>]*>/gi, "").trim()
  }

  /** B 站条目 → 列表卡片（latest / search / extract 共用底） */
  private toItem(item: BiliItem, pageUrl?: string): ExtractorListItem {
    const bvid = item.bvid || ""
    const url =
      pageUrl ||
      item.arcurl ||
      (bvid ? `https://www.bilibili.com/video/${bvid}` : "")

    const duration =
      typeof item.duration === "number"
        ? item.duration
        : typeof item.duration === "string" && /^\d+$/.test(item.duration)
          ? Number(item.duration)
          : undefined

    return {
      gid: this.md5(url || bvid || String(item.aid || "")),
      site: this.site || "bilibili.com",
      siteName: this.siteName,
      siteUrl: this.siteUrl,
      title: this.stripEm(item.title || ""),
      url,
      type: this.type,
      thumb: this.fixUrl(item.pic || ""),
      author: item.owner?.name || item.author,
      intro: item.desc || item.description,
      duration,
      createTime: item.pubdate,
    }
  }

  /** 综合热门：/x/web-interface/popular */
  async latest(page = 1): Promise<ExtractorListItem[] | null> {
    const res = await this.get(`${API_WEB}/popular`, {
      params: { ps: 20, pn: page || 1 },
      headers: { Referer: "https://www.bilibili.com/v/popular/all/" },
    })

    if (res?.data?.code !== 0) {
      console.log("bilibili latest failed:", res)
      return null
    }

    const list: BiliItem[] = res.data?.list || []
    return list.map((item) => this.toItem(item))
  }

  /** 全站搜索：/x/web-interface/search/all/v2，只取 result_type=video */
  async search(key: string, page = 1): Promise<ExtractorListItem[] | null> {
    const encodeStr = encodeURIComponent(key)
    const res = await this.get(`${API_WEB}/search/all/v2`, {
      params: {
        keyword: key,
        page: page || 1,
        order: "totalrank",
      },
      headers: {
        Referer: `https://search.bilibili.com/all?keyword=${encodeStr}`,
      },
    })

    if (res?.data?.code !== 0) {
      console.log("bilibili search failed:", res)
      return null
    }

    const videos: BiliItem[] =
      res.data?.result?.find(
        (x: { result_type?: string }) => x.result_type === "video"
      )?.data || []

    return videos.map((item) => this.toItem(item, item.arcurl))
  }

  /**
   * 详情：/x/web-interface/view
   * 分 P 写入 streams.default.parts；真正播流不在此解析。
   */
  async extract(
    url: string,
    _ops?: ExtractOpts
  ): Promise<ExtractorDetail[] | null> {
    const hit = this.validUrl(url)
    if (!hit) {
      throw new Error(this.errorList.unsupportedUrl)
    }

    const params =
      hit.api === "bv" ? { bvid: hit.params.id } : { aid: hit.params.id }

    const referer =
      hit.api === "bv"
        ? `https://www.bilibili.com/video/${hit.params.id}`
        : `https://www.bilibili.com/video/av${hit.params.id}`

    const res = await this.get(`${API_WEB}/view`, {
      params,
      headers: { Referer: referer },
    })

    if (res?.data.code !== 0 || !res.data) {
      throw new Error(this.errorList.UnableExtractPaleInfo)
    }

    const data = res.data as BiliItem
    const pageUrl = data.bvid
      ? `https://www.bilibili.com/video/${data.bvid}`
      : referer
    const item: ExtractorDetail = { ...this.toItem(data, pageUrl) }

    const pages = data.pages || []
    item.tocList = pages
    item.streams = {
      default: {
        id: "default",
        quality: "default",
        parts: pages.map((p) => ({
          id: p.cid,
          title: p.part || `P${p.page}`,
          url: data.bvid
            ? `https://www.bilibili.com/video/${data.bvid}?p=${p.page}`
            : pageUrl,
          duration: p.duration,
        })),
      },
    }

    return [item]
  }
}
