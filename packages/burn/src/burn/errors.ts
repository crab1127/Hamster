/**
 * 错误类型与错误码。
 */

export const BurnErrorCodes = {
  unsupportedUrl: "Unsupported URL",
  UnableDownloadWebpage: "Unable to download webpage",
  UnableExtractPaleInfo: "Unable to extract play info",
  urlParseFailed: "url parse failed",
  bodyParseFailed: "body parse failed",
  liveNotStart: "live not start",
  liveRoomNot: "live room not",
  needManValidate: "需要人机验证",
  needLogin: "需要登陆",
  timeout: "request timeout",
  network: "network error",
  unknown: "unknown error",
} as const

export type BurnErrorCode = keyof typeof BurnErrorCodes

export interface BurnErrorInit {
  code: string
  message?: string
  url?: string
  status?: number
  retryable?: boolean
  raw?: unknown
}

export class BurnError extends Error {
  readonly code: string
  readonly url?: string
  readonly status?: number
  readonly retryable: boolean
  readonly raw?: unknown

  constructor(init: BurnErrorInit) {
    super(init.message ?? init.code)
    this.name = "BurnError"
    this.code = init.code
    this.url = init.url
    this.status = init.status
    this.retryable = init.retryable ?? false
    this.raw = init.raw
  }

  static fromCode(
    code: BurnErrorCode,
    extra?: Omit<BurnErrorInit, "code">
  ): BurnError {
    return new BurnError({
      code,
      message: extra?.message ?? BurnErrorCodes[code],
      ...extra,
    })
  }
}
