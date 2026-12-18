/**
 * 编码嗅探 / 解码（TextDecoder 兜底）。
 */
import { CAP } from "./runtime"
import { BurnError } from "./errors"

/** latin1 扫描，不依赖 TextDecoder */
function latin1Decode(bytes: Uint8Array): string {
  let s = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk)
    s += String.fromCharCode.apply(null, slice as unknown as number[])
  }
  return s
}

/** 纯 JS 的 GBK/GB2312 解码表太重；这里只做 UTF-8 主动路径 + 编码名嗅探，
 *  真正解码交给 TextDecoder（QuickJS 宿主若提供则用，否则回退 UTF-8）。 */
function sniffCharset(bytes: Uint8Array): string | undefined {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return "utf-8"
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
    return "utf-16le"
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff)
    return "utf-16be"

  const head = latin1Decode(bytes.subarray(0, 4096))
  const meta =
    head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i) ??
    head.match(/<\?xml[^>]+encoding\s*=\s*["']([\w-]+)/i)
  return meta?.[1]
}

export function decodeBytes(bytes: Uint8Array, contentType: string): string {
  let charset = contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
  if (!charset) charset = sniffCharset(bytes)
  charset = (charset || "utf-8").toLowerCase()

  if (CAP.textDecoder) {
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      return new TextDecoder("utf-8").decode(bytes)
    }
  }

  // 兜底：QuickJS 无 TextDecoder —— 宿主应在 prelude 注入 TextDecoder。
  // 若确实没有，只支持 utf-8 且用最简实现。
  if (charset === "utf-8" || charset === "utf8") {
    return utf8DecodeFallback(bytes)
  }
  throw new BurnError({
    code: "bodyParseFailed",
    message: `TextDecoder unavailable and charset=${charset} unsupported in this runtime`,
  })
}

/** 极简 UTF-8 解码（无 TextDecoder 时的最后手段） */
function utf8DecodeFallback(bytes: Uint8Array): string {
  let out = ""
  let i = 0
  const n = bytes.length
  while (i < n) {
    const b0 = bytes[i++]
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
    } else if (b0 < 0xe0 && i < n) {
      const b1 = bytes[i++]
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f))
    } else if (b0 < 0xf0 && i + 1 < n) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
      )
    } else if (i + 2 < n) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      const b3 = bytes[i++]
      let cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f)
      cp -= 0x10000
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
    }
  }
  return out
}
