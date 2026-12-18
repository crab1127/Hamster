/**
 * RSS 解析辅助纯函数（xml 节点归一化）。
 */

export function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v == null) return []
  return Array.isArray(v) ? v : [v]
}

export function textOf(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "string" || typeof v === "number") return String(v).trim()
  if (typeof v === "object" && v !== null && "#text" in v) {
    return String((v as { "#text": unknown })["#text"] ?? "").trim()
  }
  return ""
}

export function pickAtomLink(link: unknown): string {
  if (!link) return ""
  if (typeof link === "string") return link
  const links = asArray(link) as Array<string | Record<string, unknown>>
  const alternate =
    links.find((l) => {
      if (typeof l === "string") return true
      const rel = l["@_rel"]
      return !rel || rel === "alternate" || rel === "self"
    }) || links[0]
  if (!alternate) return ""
  if (typeof alternate === "string") return alternate
  return String(alternate["@_href"] || alternate["#text"] || "").trim()
}

export function pickEnclosureOrMedia(
  node: Record<string, unknown> | undefined
): string {
  if (!node) return ""
  const enc = node.enclosure as Record<string, unknown> | undefined
  if (enc?.["@_url"] && String(enc["@_type"] || "").startsWith("image")) {
    return String(enc["@_url"])
  }
  if (enc?.["@_url"]) return String(enc["@_url"])
  const thumb = node["media:thumbnail"] as Record<string, unknown> | undefined
  if (thumb?.["@_url"]) return String(thumb["@_url"])
  const media = node["media:content"] as Record<string, unknown> | undefined
  if (media?.["@_url"]) return String(media["@_url"])
  return ""
}
