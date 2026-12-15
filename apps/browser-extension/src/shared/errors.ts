import { t } from "@/i18n/core";

/**
 * 服务端错误码 → 用户能看懂的一句话。
 *
 * 服务端 `ErrorBody.message` 是英文或内部文案（`invalid url: ...`），直接摆在侧栏
 * 那一条素材下面既啰嗦又看不懂。扩展按 `code` 给一句确定的说明，个别码补上原始
 * message 里有用的部分（例如 `INVALID_REQUEST` 会把「链接里有空白」带出来）。
 */
const HUMAN: Record<string, string> = {
  // 扩展侧自造
  OFFLINE: "errors.OFFLINE",
  NETWORK: "errors.NETWORK",
  BAD_RESPONSE: "errors.BAD_RESPONSE",
  // 服务端 import（D-065）
  INVALID_URL: "errors.INVALID_URL",
  UNSUPPORTED_TYPE: "errors.UNSUPPORTED_TYPE",
  FILE_TOO_LARGE: "errors.FILE_TOO_LARGE",
  FETCH_FAILED: "errors.FETCH_FAILED",
  // 服务端 collect（D-061）
  TOOL_NOT_READY: "errors.TOOL_NOT_READY",
  INVALID_REQUEST: "errors.INVALID_REQUEST",
  NOT_IMPLEMENTED: "errors.NOT_IMPLEMENTED",
  INTERNAL_ERROR: "errors.INTERNAL_ERROR",
};

/**
 * 失败原因文案。
 *
 * 未知码回落 `HTTP_<status>` 或原始 message，不吞信息——用户复制去报 issue 时
 * 至少能看到服务端到底说了什么。
 */
export function describeApiError(code: string, message: string, status: number | null): string {
  const known = HUMAN[code];
  if (known) {
    return t(known);
  }
  if (code.startsWith("HTTP_")) {
    const codeStatus = status ?? Number(code.slice(5));
    return message
      ? t("errors.httpStatusWithMessage", { status: codeStatus, message })
      : t("errors.httpStatus", { status: codeStatus });
  }
  return message || code;
}
