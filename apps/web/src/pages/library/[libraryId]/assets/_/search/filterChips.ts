import { translate } from "@/i18n";
/**
 * 已生效筛选条件 → 可展示 / 可单条移除的 chips。
 * 搜索框内和浮层里共用同一份描述，保证「框里看到的」与「浮层里改的」永远一致。
 */

import {
  MEDIA_KIND_EXTENSIONS,
  MEDIA_KIND_LABELS,
  ORIENTATION_OPTIONS,
  USAGE_STATUS_OPTIONS,
  excludeFlagKey,
  fullKindsOf,
  looseExtensionsOf,
  modifiedWithinLabel,
  parseLocalDate,
  type FilterGroup,
  type LibraryFilter,
} from "./filters";

export type { FilterGroup } from "./filters";

/** 给 chip 文案加「排除」前缀（排除态是取反筛选）。 */
function withExcluded(excluded: boolean, text: string): string {
  return excluded ? translate("排除 {{p0}}", { p0: text }) : text;
}

export const FILTER_GROUP_LABELS: Record<FilterGroup, string> = {
  kinds: translate("类型"),
  extensions: translate("后缀名"),
  rating: translate("评分"),
  shape: translate("形状"),
  size: translate("大小"),
  duration: translate("时长"),
  modified: translate("修改日期"),
  width: translate("宽度"),
  height: translate("高度"),
  longEdge: translate("长边"),
  status: translate("使用状态"),
  source: translate("平台来源"),
  color: translate("颜色"),
  tags: translate("标签"),
};

export interface ActiveFilterChip {
  key: string;
  /** 点击 chip 要重新打开的编辑面板；undefined 表示只可移除（如语义 / 以图找相似）。 */
  group?: FilterGroup;
  /** 框内紧凑文案，如「图片、视频」「大于 1 MB」。 */
  shortLabel: string;
  /** 浮层里带类别前缀的完整文案，如「类型：图片、视频」。 */
  label: string;
  /** 该条件是否处于「排除」语义。 */
  excluded?: boolean;
  swatch?: string;
  /** 移除该条件需要写回的 filter patch。 */
  clear: Partial<LibraryFilter>;
}

/** 某个分组的条件当前是否被「排除」。 */
export function isGroupExcluded(filter: LibraryFilter, group: FilterGroup): boolean {
  return filter.excluded.includes(excludeFlagKey(group));
}

/** 生成切换某分组「排除」标志的 patch。 */
export function setGroupExcluded(
  filter: LibraryFilter,
  group: FilterGroup,
  excluded: boolean,
): Partial<LibraryFilter> {
  const key = excludeFlagKey(group);
  const rest = filter.excluded.filter((item) => item !== key);
  return { excluded: excluded ? [...rest, key] : rest };
}

function rangeText(min: string, max: string, unit: string): string | null {
  const lo = min.trim();
  const hi = max.trim();
  if (!lo && !hi) return null;
  if (lo && hi) return `${lo}–${hi} ${unit}`;
  return lo ? translate("大于 {{p0}} {{p1}}", { p0: lo, p1: unit }) : translate("小于 {{p0}} {{p1}}", { p0: hi, p1: unit });
}

function modifiedText(filter: LibraryFilter): string | null {
  if (filter.modifiedWithin) {
    return modifiedWithinLabel(filter.modifiedWithin);
  }
  const after = parseLocalDate(filter.modifiedAfter) ? filter.modifiedAfter.trim() : "";
  const before = parseLocalDate(filter.modifiedBefore) ? filter.modifiedBefore.trim() : "";
  if (after && before) return `${after} ~ ${before}`;
  if (after) return translate("晚于 {{p0}}", { p0: after });
  if (before) return translate("早于 {{p0}}", { p0: before });
  return null;
}

function compactList(items: string[], limit = 4): string {
  if (items.length <= limit) return items.join(translate("、"));
  return translate("{{p0}} 等 {{p1}} 项", { p0: items.slice(0, limit).join(translate("、")), p1: items.length });
}

/** 按固定顺序描述所有已生效条件（不含关键词与搜索范围）。 */
export function buildFilterChips(filter: LibraryFilter): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];
  const extensionsExcluded = isGroupExcluded(filter, "extensions");

  // ---- 类型（完整覆盖的大类）与格式（零散后缀）----
  const fullKinds = fullKindsOf(filter.extensions);
  if (fullKinds.length > 0) {
    const text = compactList(fullKinds.map((kind) => MEDIA_KIND_LABELS[kind]));
    const covered = new Set(fullKinds.flatMap((kind) => MEDIA_KIND_EXTENSIONS[kind]));
    const nextExtensions = filter.extensions.filter((ext) => !covered.has(ext));
    chips.push({
      key: "kinds",
      group: "kinds",
      excluded: extensionsExcluded,
      shortLabel: withExcluded(extensionsExcluded, text),
      label: withExcluded(extensionsExcluded, translate("类型：{{p0}}", { p0: text })),
      clear: {
        extensions: nextExtensions,
        excluded:
          nextExtensions.length === 0
            ? filter.excluded.filter((group) => group !== "extensions")
            : filter.excluded,
      },
    });
  }
  const looseExtensions = looseExtensionsOf(filter.extensions);
  if (looseExtensions.length > 0) {
    const text = compactList(looseExtensions);
    const looseSet = new Set(looseExtensions);
    const nextExtensions = filter.extensions.filter((ext) => !looseSet.has(ext));
    chips.push({
      key: "extensions",
      group: "extensions",
      excluded: extensionsExcluded,
      shortLabel: withExcluded(extensionsExcluded, text),
      label: withExcluded(extensionsExcluded, translate("后缀名：{{p0}}", { p0: text })),
      clear: {
        extensions: nextExtensions,
        excluded:
          nextExtensions.length === 0
            ? filter.excluded.filter((group) => group !== "extensions")
            : filter.excluded,
      },
    });
  }

  // ---- 评分 ----
  if (filter.ratings.length > 0) {
    const excluded = isGroupExcluded(filter, "rating");
    const text = filter.ratings
      .map((value) => (value === 0 ? translate("未评分") : translate("{{p0}} 星", { p0: value })))
      .join(translate("、"));
    chips.push({
      key: "rating",
      group: "rating",
      excluded,
      shortLabel: withExcluded(excluded, text),
      label: withExcluded(excluded, translate("评分：{{p0}}", { p0: text })),
      clear: { ratings: [], excluded: filter.excluded.filter((g) => g !== "rating") },
    });
  }

  // ---- 形状 ----
  if (filter.orientations.length > 0) {
    const excluded = isGroupExcluded(filter, "shape");
    const text = filter.orientations
      .map((value) => ORIENTATION_OPTIONS.find((option) => option.value === value)?.label ?? value)
      .join(translate("、"));
    chips.push({
      key: "shape",
      group: "shape",
      excluded,
      shortLabel: withExcluded(excluded, text),
      label: withExcluded(excluded, translate("形状：{{p0}}", { p0: text })),
      clear: { orientations: [], excluded: filter.excluded.filter((g) => g !== "shape") },
    });
  }

  // ---- 大小 ----
  const size = rangeText(filter.minSize, filter.maxSize, "MB");
  if (size) {
    const excluded = isGroupExcluded(filter, "size");
    chips.push({
      key: "size",
      group: "size",
      excluded,
      shortLabel: withExcluded(excluded, size),
      label: withExcluded(excluded, translate("大小：{{p0}}", { p0: size })),
      clear: {
        minSize: "",
        maxSize: "",
        excluded: filter.excluded.filter((g) => g !== "size"),
      },
    });
  }

  // ---- 时长 ----
  const duration = rangeText(filter.minDuration, filter.maxDuration, translate("秒"));
  if (duration) {
    const excluded = isGroupExcluded(filter, "duration");
    chips.push({
      key: "duration",
      group: "duration",
      excluded,
      shortLabel: withExcluded(excluded, duration),
      label: withExcluded(excluded, translate("时长：{{p0}}", { p0: duration })),
      clear: {
        minDuration: "",
        maxDuration: "",
        excluded: filter.excluded.filter((g) => g !== "duration"),
      },
    });
  }

  // ---- 修改日期 ----
  const modified = modifiedText(filter);
  if (modified) {
    const excluded = isGroupExcluded(filter, "modified");
    chips.push({
      key: "modified",
      group: "modified",
      excluded,
      shortLabel: withExcluded(excluded, modified),
      label: withExcluded(excluded, translate("修改日期：{{p0}}", { p0: modified })),
      clear: {
        modifiedWithin: "",
        modifiedAfter: "",
        modifiedBefore: "",
        excluded: filter.excluded.filter((g) => g !== "modified"),
      },
    });
  }

  // ---- 宽度 / 高度 / 长边 ----
  const width = rangeText(filter.minWidth, filter.maxWidth, "px");
  if (width) {
    const excluded = isGroupExcluded(filter, "width");
    chips.push({
      key: "width",
      group: "width",
      excluded,
      shortLabel: withExcluded(excluded, translate("宽 {{p0}}", { p0: width })),
      label: withExcluded(excluded, translate("宽度：{{p0}}", { p0: width })),
      clear: {
        minWidth: "",
        maxWidth: "",
        excluded: filter.excluded.filter((g) => g !== "width"),
      },
    });
  }

  const height = rangeText(filter.minHeight, filter.maxHeight, "px");
  if (height) {
    const excluded = isGroupExcluded(filter, "height");
    chips.push({
      key: "height",
      group: "height",
      excluded,
      shortLabel: withExcluded(excluded, translate("高 {{p0}}", { p0: height })),
      label: withExcluded(excluded, translate("高度：{{p0}}", { p0: height })),
      clear: {
        minHeight: "",
        maxHeight: "",
        excluded: filter.excluded.filter((g) => g !== "height"),
      },
    });
  }

  const longEdge = rangeText(filter.minLongEdge, filter.maxLongEdge, "px");
  if (longEdge) {
    const excluded = isGroupExcluded(filter, "longEdge");
    chips.push({
      key: "longEdge",
      group: "longEdge",
      excluded,
      shortLabel: withExcluded(excluded, translate("长边 {{p0}}", { p0: longEdge })),
      label: withExcluded(excluded, translate("长边：{{p0}}", { p0: longEdge })),
      clear: {
        minLongEdge: "",
        maxLongEdge: "",
        excluded: filter.excluded.filter((g) => g !== "longEdge"),
      },
    });
  }

  // ---- 使用状态 ----
  if (filter.usageStatus !== "") {
    const excluded = isGroupExcluded(filter, "status");
    const label =
      USAGE_STATUS_OPTIONS.find((option) => option.value === filter.usageStatus)?.label ??
      filter.usageStatus;
    chips.push({
      key: "status",
      group: "status",
      excluded,
      shortLabel: withExcluded(excluded, label),
      label: withExcluded(excluded, translate("使用状态：{{p0}}", { p0: label })),
      clear: { usageStatus: "", excluded: filter.excluded.filter((g) => g !== "status") },
    });
  }

  // ---- 平台来源 ----
  const source = filter.platformSource.trim();
  if (source) {
    const excluded = isGroupExcluded(filter, "source");
    chips.push({
      key: "source",
      group: "source",
      excluded,
      shortLabel: withExcluded(excluded, source),
      label: withExcluded(excluded, translate("平台来源：{{p0}}", { p0: source })),
      clear: { platformSource: "", excluded: filter.excluded.filter((g) => g !== "source") },
    });
  }

  // ---- 颜色 ----
  if (filter.color) {
    const excluded = isGroupExcluded(filter, "color");
    chips.push({
      key: "color",
      group: "color",
      excluded,
      shortLabel: withExcluded(excluded, filter.color),
      label: withExcluded(excluded, translate("颜色：{{p0}}", { p0: filter.color })),
      swatch: filter.color.length >= 4 ? filter.color : undefined,
      clear: { color: "", excluded: filter.excluded.filter((g) => g !== "color") },
    });
  }

  // ---- 标签（逐个 chip）----
  const tagsExcluded = isGroupExcluded(filter, "tags");
  for (const tag of filter.tags) {
    const nextTags = filter.tags.filter((item) => item !== tag);
    chips.push({
      key: `tag:${tag}`,
      group: "tags",
      excluded: tagsExcluded,
      shortLabel: withExcluded(tagsExcluded, tag),
      label: withExcluded(tagsExcluded, translate("标签：{{p0}}", { p0: tag })),
      clear: {
        tags: nextTags,
        excluded:
          nextTags.length === 0
            ? filter.excluded.filter((g) => g !== "tags")
            : filter.excluded,
      },
    });
  }

  if (filter.similarTo.trim()) {
    chips.push({
      key: "similar",
      shortLabel: translate("以图找相似"),
      label: translate("以图找相似"),
      clear: { similarTo: "" },
    });
  }

  // 智能搜索是默认行为不占 chip；只有字幕 RAG 单独一档时提示，可一键切回智能搜索。
  if (filter.searchMode === "subtitle" && filter.query.trim()) {
    chips.push({
      key: "searchMode",
      shortLabel: translate("字幕 RAG"),
      label: translate("搜索方式：字幕 RAG"),
      clear: { searchMode: "smart" },
    });
  }

  return chips;
}

/** 「清除筛选」：只清条件，保留关键词输入与搜索范围。 */
export function clearConditionPatch(): Partial<LibraryFilter> {
  return {
    similarTo: "",
    searchMode: "smart",
    extensions: [],
    minWidth: "",
    maxWidth: "",
    minHeight: "",
    maxHeight: "",
    minLongEdge: "",
    maxLongEdge: "",
    ratings: [],
    orientations: [],
    minDuration: "",
    maxDuration: "",
    minSize: "",
    maxSize: "",
    modifiedWithin: "",
    modifiedAfter: "",
    modifiedBefore: "",
    usageStatus: "",
    platformSource: "",
    color: "",
    tags: [],
    excluded: [],
  };
}
