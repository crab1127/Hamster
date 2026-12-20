/**
 * 服务端设置注册表的默认值镜像（阶段 0 基础设施）。
 *
 * 权威来源：`apps/server/src/settings_api.rs` 的 `DEFINITIONS`。
 * 新增 / 修改设置 key 必须两边同步。后端在 GET 时会把默认值合并进响应，
 * 这里的常量仅用于「值尚未加载」时的回退与类型提示，避免首屏 undefined。
 */
export const SETTINGS_DEFAULTS = {
  "ui.theme_mode": "system",
  "ui.assets_default_view": "grid",
  "ui.assets_default_sort": "created_at:desc",
  "search.default_engine": "text",
  "collect.default_quality": "best",
  "collect.max_concurrent": "8",
  "collect.playlist_interval_seconds": "3600",
  "collect.live_interval_seconds": "300",
  "analysis.thumbnail_enabled": "true",
  "analysis.color_enabled": "true",
  "analysis.embed_enabled": "true",
  "analysis.asr_enabled": "true",
  "analysis.max_total": "16",
  "analysis.max_image": "8",
  "analysis.max_video": "2",
  "analysis.max_hash": "4",
  "analysis.max_embed": "1",
  "analysis.max_text": "2",
  "analysis.max_asr": "1",
  "scan.default_mode": "index",
  "scan.mirror_folders": "false",
  "scan.max_file_size_mb": "4096",
  "asr.language": "auto",
  "asr.threads": "4",
} as const;

export type SettingKey = keyof typeof SETTINGS_DEFAULTS;

/** 从服务端返回值取设置，缺失或空串时回退到本地默认镜像。 */
export function settingValue(
  values: Record<string, string> | undefined,
  key: SettingKey,
): string {
  const raw = values?.[key];
  return raw && raw.length > 0 ? raw : SETTINGS_DEFAULTS[key];
}

export function settingBool(
  values: Record<string, string> | undefined,
  key: SettingKey,
): boolean {
  return settingValue(values, key) === "true";
}

export function settingNumber(
  values: Record<string, string> | undefined,
  key: SettingKey,
): number {
  return Number(settingValue(values, key));
}
