/**
 * 服务端错误码 → 用户能看懂的一句话。
 *
 * 服务端 `ErrorBody.message` 是英文或内部文案（`invalid url: ...`），直接摆在侧栏
 * 那一条素材下面既啰嗦又看不懂。扩展按 `code` 给一句确定的中文，个别码补上原始
 * message 里有用的部分（例如 `INVALID_REQUEST` 会把「链接里有空白」带出来）。
 */
const HUMAN: Record<string, string> = {
  // 扩展侧自造
  OFFLINE: "未连接 MediaForge 服务端，请先启动桌面版",
  NETWORK: "请求本机服务端失败（连接被拒绝或超时）",
  BAD_RESPONSE: "服务端返回的不是 JSON",
  // 服务端 import（D-065）
  INVALID_URL: "地址不合法：只允许公网 http(s)，内网 / 回环地址会被拒绝",
  UNSUPPORTED_TYPE: "不是图片内容（服务端按文件头判定，HTML 错误页等会被拒绝）",
  FILE_TOO_LARGE: "文件超过 100MB 上限",
  FETCH_FAILED: "下载失败：防盗链、超时或上游返回错误",
  // 服务端 collect（D-061）
  TOOL_NOT_READY: "yt-dlp 还没安装，去设置页安装后再采集",
  INVALID_REQUEST: "请求参数不合法",
  NOT_IMPLEMENTED: "服务端尚未实现该能力",
  INTERNAL_ERROR: "服务端内部错误",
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
    return known;
  }
  if (code.startsWith("HTTP_")) {
    return `服务端返回 HTTP ${status ?? code.slice(5)}${message ? `：${message}` : ""}`;
  }
  return message || code;
}
