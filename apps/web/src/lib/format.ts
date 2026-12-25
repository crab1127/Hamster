/** 展示用格式化：只在 UI 层做，不改原始数据。 */

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) {
    return "—";
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${SIZE_UNITS[unit]}`;
}

/** 毫秒转 `m:ss`，不足 1 分钟也补齐秒。 */
export function formatDuration(ms?: number): string | undefined {
  if (!ms || ms <= 0) {
    return undefined;
  }
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** ISO 时间转 `YYYY-MM-DD`，无效值返回空串（调用方决定是否展示）。 */
export function formatDate(iso?: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toISOString().slice(0, 10);
}

/** ISO 时间转 `YYYY-MM-DD HHmmss`（本地时间），用于 Windows 图标视图的导入时间行。 */
export function formatImportStamp(iso?: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 语义相似度：0~1 的余弦值保留两位；非语义结果（无分数）返回 undefined。 */
export function formatScore(score?: number): string | undefined {
  if (score === undefined || !Number.isFinite(score)) {
    return undefined;
  }
  return score.toFixed(2);
}
