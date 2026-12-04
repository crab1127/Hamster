import type { FilterCondition } from "@/api/types";
import {
  MEDIA_KIND_EXTENSIONS,
  MEDIA_KIND_LABELS,
  USAGE_STATUS_OPTIONS,
  type MediaKind,
  filterToCondition,
  type LibraryFilter,
} from "./filters";

/** 把条件收成可读短句，供合集规则条展示。 */
export function describeFilterCondition(condition: FilterCondition): string[] {
  const parts: string[] = [];

  if (condition.query?.trim()) {
    parts.push(`搜索「${condition.query.trim()}」`);
  }

  const extensions = (condition.extensions ?? []).map((item) => item.toLowerCase());
  if (extensions.length > 0) {
    const kinds = (Object.keys(MEDIA_KIND_EXTENSIONS) as MediaKind[]).filter((kind) =>
      extensions.some((extension) => MEDIA_KIND_EXTENSIONS[kind].includes(extension)),
    );
    if (kinds.length > 0) {
      parts.push(`类型：${kinds.map((kind) => MEDIA_KIND_LABELS[kind]).join(" / ")}`);
    } else {
      parts.push(`扩展名：${extensions.join(", ")}`);
    }
  }

  if (condition.tags && condition.tags.length > 0) {
    parts.push(`标签：${condition.tags.join(" + ")}`);
  }

  if (condition.min_width !== undefined || condition.max_width !== undefined) {
    parts.push(
      `宽度 ${condition.min_width ?? "…"}–${condition.max_width ?? "…"} px`,
    );
  }

  if (condition.min_duration_ms !== undefined || condition.max_duration_ms !== undefined) {
    const min =
      condition.min_duration_ms === undefined
        ? "…"
        : String(Math.round(condition.min_duration_ms / 1000));
    const max =
      condition.max_duration_ms === undefined
        ? "…"
        : String(Math.round(condition.max_duration_ms / 1000));
    parts.push(`时长 ${min}–${max} s`);
  }

  if (condition.min_file_size !== undefined || condition.max_file_size !== undefined) {
    const toMb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
    const min = condition.min_file_size === undefined ? "…" : toMb(condition.min_file_size);
    const max = condition.max_file_size === undefined ? "…" : toMb(condition.max_file_size);
    parts.push(`大小 ${min}–${max} MB`);
  }

  if (condition.usage_status !== undefined) {
    const label =
      USAGE_STATUS_OPTIONS.find((item) => item.value === String(condition.usage_status))?.label ??
      String(condition.usage_status);
    parts.push(`状态：${label}`);
  }

  if (condition.platform_source?.trim()) {
    parts.push(`来源：${condition.platform_source.trim()}`);
  }

  if (condition.color_dominant?.trim()) {
    parts.push(`颜色：${condition.color_dominant.trim()}`);
  }

  if (condition.path_prefix?.trim()) {
    const deep = condition.include_subfolders === false ? "（仅本层）" : "（含子夹）";
    parts.push(`路径 ${condition.path_prefix.trim()}${deep}`);
  }

  return parts;
}

export function describeLibraryFilter(filter: LibraryFilter): string[] {
  return describeFilterCondition(filterToCondition(filter));
}
