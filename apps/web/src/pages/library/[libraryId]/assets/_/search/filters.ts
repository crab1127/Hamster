import { translate } from "@/i18n";
//! 筛选条件模型：只在这里做“表单字符串 ↔ SearchRequest ↔ URL query”的转换。
//! 数字字段一律用字符串保存：用户输入 `1` 后还要接着打 `920`，中途不允许变成 NaN。

import type {
  FilterCondition,
  SearchRequest,
  SemanticEngine,
  SortField,
  SortOrder,
} from "@/api/types";
import { readLocalPreference } from "@/lib/localPreferences";

/**
 * 类型 / 格式分组。
 * 数据层只用 `extensions` 一个真源：选某个“类型”等价于把该组全部后缀写进 extensions，
 * 这样类型与后缀名两种入口永远一致，也不会出现「图片 + png」互相打架。
 */
export type MediaKind = "image" | "video" | "audio" | "model3d" | "document" | "font" | "other";

export const MEDIA_KINDS: readonly MediaKind[] = [
  "image",
  "video",
  "audio",
  "model3d",
  "document",
  "font",
  "other",
];

export const MEDIA_KIND_LABELS: Record<MediaKind, string> = {
  image: translate("图片"),
  video: translate("视频"),
  audio: translate("音频"),
  model3d: translate("3D 模型"),
  document: translate("文档"),
  font: translate("字体"),
  other: translate("其他"),
};

/** 每个大类包含的扩展名（小写、不含点），与后端 `extensions` 字段直接对应。 */
export const MEDIA_KIND_EXTENSIONS: Record<MediaKind, string[]> = {
  image: [
    "png",
    "jpg",
    "jpeg",
    "jfif",
    "gif",
    "tif",
    "tiff",
    "webp",
    "avif",
    "svg",
    "bmp",
    "ico",
    "psd",
    "exr",
    "tga",
    "raw",
    "dng",
    "cr2",
    "cr3",
    "nef",
    "arw",
    "raf",
    "orf",
    "rw2",
  ],
  video: ["mp4", "mov", "avi", "wmv", "webm", "mkv", "m4v", "flv"],
  audio: ["wav", "mp3", "ogg", "oga", "m4a", "aac", "flac", "opus", "aif", "aiff", "ac3"],
  model3d: ["fbx", "obj", "gltf", "glb", "stl"],
  document: ["pdf", "ai"],
  font: ["ttf", "otf", "woff", "woff2", "ttc"],
  other: ["html", "hdf", "htm", "txt"],
};

export const EXTENSION_GROUPS: ReadonlyArray<{
  kind: MediaKind;
  label: string;
  extensions: string[];
}> = MEDIA_KINDS.map((kind) => ({
  kind,
  label: MEDIA_KIND_LABELS[kind],
  extensions: MEDIA_KIND_EXTENSIONS[kind],
}));

export function isMediaKind(value: string): value is MediaKind {
  return (MEDIA_KINDS as readonly string[]).includes(value);
}

/** 搜索方式：智能（文件名优先、语义兜底）或字幕 RAG（独立走字幕窗口向量）。 */
export type SearchMode = "smart" | "subtitle";

/** 长宽关系（形状）筛选。 */
export type Orientation = "landscape" | "portrait" | "square";

export const ORIENTATION_OPTIONS: ReadonlyArray<{ value: Orientation; label: string }> = [
  { value: "landscape", label: translate("横图") },
  { value: "portrait", label: translate("竖图") },
  { value: "square", label: translate("方图") },
];

/** 评分筛选：0 代表未评分，1–5 是精确星级。 */
export const RATING_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: translate("未评分") },
  { value: 1, label: translate("1 星") },
  { value: 2, label: translate("2 星") },
  { value: 3, label: translate("3 星") },
  { value: 4, label: translate("4 星") },
  { value: 5, label: translate("5 星") },
];

/** 常用颜色板（平铺行与下拉面板共用）。 */
export const COLOR_SWATCHES: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "#e53935", label: translate("红") },
  { hex: "#fb8c00", label: translate("橙") },
  { hex: "#fdd835", label: translate("黄") },
  { hex: "#43a047", label: translate("绿") },
  { hex: "#00acc1", label: translate("青") },
  { hex: "#1e88e5", label: translate("蓝") },
  { hex: "#8e24aa", label: translate("紫") },
  { hex: "#d81b60", label: translate("粉") },
  { hex: "#6d4c41", label: translate("棕") },
  { hex: "#000000", label: translate("黑") },
  { hex: "#757575", label: translate("灰") },
  { hex: "#ffffff", label: translate("白") },
];

export const USAGE_STATUS_OPTIONS = [
  { value: "", label: translate("全部状态") },
  { value: "0", label: translate("未使用") },
  { value: "1", label: translate("已使用") },
  { value: "2", label: translate("已导出") },
] as const;

/** 修改日期快捷区间；空串表示未启用。 */
export type ModifiedWithin = "today" | "7d" | "30d" | "year";

export const MODIFIED_WITHIN_OPTIONS: ReadonlyArray<{
  value: ModifiedWithin;
  label: string;
}> = [
  { value: "today", label: translate("今天") },
  { value: "7d", label: translate("最近 7 天") },
  { value: "30d", label: translate("最近 30 天") },
  { value: "year", label: translate("今年") },
];

export function modifiedWithinLabel(value: string): string {
  return MODIFIED_WITHIN_OPTIONS.find((option) => option.value === value)?.label ?? "";
}

/** 排序复合值：URL 里拆成 `sort` + `order` 两个参数。 */
export const SORT_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
  sort: SortField;
  order: SortOrder;
}> = [
  { value: "created_at:desc", label: translate("最近导入"), sort: "created_at", order: "desc" },
  { value: "created_at:asc", label: translate("最早导入"), sort: "created_at", order: "asc" },
  { value: "file_name:asc", label: translate("名称 A→Z"), sort: "file_name", order: "asc" },
  { value: "file_size:desc", label: translate("文件从大到小"), sort: "file_size", order: "desc" },
  { value: "duration_ms:desc", label: translate("时长从长到短"), sort: "duration_ms", order: "desc" },
];

export const DEFAULT_SORT: { sort: SortField; order: SortOrder } = {
  sort: "created_at",
  order: "desc",
};

/**
 * 语义引擎：`clip` 看画面、`text` 读 `description`、`subtitle` 读字幕窗口向量。
 * 搜索框只暴露「智能搜索 / 字幕 RAG」两档，这里的引擎用于：
 * - 字幕 RAG 恒为 `subtitle`；
 * - 智能搜索的语义兜底沿用设置页「默认语义引擎」（clip / text，subtitle 会回落 clip）。
 */
export const SEMANTIC_ENGINES: ReadonlyArray<{
  value: SemanticEngine;
  label: string;
  hint: string;
}> = [
  { value: "clip", label: translate("视觉"), hint: translate("用画面跨模态匹配（需已启用 Chinese-CLIP）") },
  { value: "text", label: translate("描述"), hint: translate("用 description 文本向量匹配（需已启用 bge-small-zh）") },
  { value: "subtitle", label: translate("台词"), hint: translate("用字幕窗口向量匹配（需已启用 bge-small-zh 且素材有字幕）") },
];

export const DEFAULT_SEMANTIC_ENGINE: SemanticEngine = "clip";

/**
 * 语义检索的默认引擎：来自设置页偏好，离线 / 首次访问回退 clip。
 * 与视图/排序同理，URL 解析是纯函数，这里同步读 localStorage 镜像。
 */
export function defaultEngine(): SemanticEngine {
  const raw = readLocalPreference("search.default_engine");
  return SEMANTIC_ENGINES.find((option) => option.value === raw)?.value ?? DEFAULT_SEMANTIC_ENGINE;
}

/** URL 里的引擎值：只认清单内的，缺省 / 非法值回落到用户默认引擎。 */
function parseEngine(raw: string | null): SemanticEngine {
  return SEMANTIC_ENGINES.find((option) => option.value === raw)?.value ?? defaultEngine();
}

/** 筛选分组（浮层里 trigger / chip 的分组，也是「排除」标志的单位）。 */
export type FilterGroup =
  | "kinds"
  | "extensions"
  | "rating"
  | "shape"
  | "size"
  | "duration"
  | "modified"
  | "width"
  | "height"
  | "longEdge"
  | "status"
  | "source"
  | "color"
  | "tags";

/** 浮层里展示筛选入口的固定顺序。 */
export const FILTER_GROUPS: readonly FilterGroup[] = [
  "kinds",
  "extensions",
  "rating",
  "shape",
  "size",
  "duration",
  "modified",
  "width",
  "height",
  "longEdge",
  "status",
  "source",
  "color",
  "tags",
];

/** 平铺展示的常见筛选分组（选项少、枚举固定，直接点选）。extensions 不单独成行，并入 kinds 行的后缀名入口。 */
export type FlatFilterGroup = "kinds" | "rating" | "shape" | "color" | "tags";

export const FLAT_FILTER_GROUPS: readonly FlatFilterGroup[] = [
  "kinds",
  "rating",
  "shape",
  "color",
  "tags",
];

/**
 * 分组 → 后端 `exclude` 字段名。
 * `kinds` 与 `extensions` 是同一底层字段（extensions）的两种视图：排除统一记在 extensions。
 */
export const FILTER_GROUP_EXCLUDE_KEY: Record<FilterGroup, string> = {
  kinds: "extensions",
  extensions: "extensions",
  rating: "ratings",
  shape: "orientations",
  size: "size",
  duration: "duration",
  modified: "modified",
  width: "width",
  height: "height",
  longEdge: "long_edge",
  status: "status",
  source: "source",
  color: "color",
  tags: "tags",
};

/** 分组对应的排除标志 key：kinds 与 extensions 共享 extensions。 */
export function excludeFlagKey(group: FilterGroup): FilterGroup {
  return group === "kinds" ? "extensions" : group;
}

export interface LibraryFilter {
  query: string;
  /** 搜索方式：默认智能（文件名优先、语义兜底）；字幕 RAG 单独一档。 */
  searchMode: SearchMode;
  /** 智能搜索的语义兜底引擎（来自设置页偏好）；字幕 RAG 恒用 subtitle。 */
  engine: SemanticEngine;
  /** 以图找相似：素材 id。 */
  similarTo: string;
  /** 具体后缀名（小写、不含点）。类型选择只是把整组后缀写入这里。 */
  extensions: string[];
  /** 宽度，px。 */
  minWidth: string;
  maxWidth: string;
  /** 高度，px。 */
  minHeight: string;
  maxHeight: string;
  /** 长边（max(width, height)），px。 */
  minLongEdge: string;
  maxLongEdge: string;
  /** 精确星级多选：0=未评分，1–5=星级。 */
  ratings: number[];
  /** 形状多选。 */
  orientations: Orientation[];
  /** 时长，秒（提交时转 ms）。 */
  minDuration: string;
  maxDuration: string;
  /** 文件大小，MB（提交时转 bytes）。 */
  minSize: string;
  maxSize: string;
  /** 修改日期快捷区间；空串表示未选快捷项。 */
  modifiedWithin: "" | ModifiedWithin;
  /** 自定义修改日期起止（本地日期，YYYY-MM-DD，含首尾）。 */
  modifiedAfter: string;
  modifiedBefore: string;
  // "" | "0" | "1" | "2"
  usageStatus: string;
  platformSource: string;
  /** 标签名，AND 语义。 */
  tags: string[];
  /** `#rrggbb` 或其前缀。 */
  color: string;
  /** 哪些筛选分组的条件要取反（排除）。kinds 的排除统一记作 extensions。 */
  excluded: FilterGroup[];
}

export const EMPTY_FILTER: LibraryFilter = {
  query: "",
  searchMode: "smart",
  engine: DEFAULT_SEMANTIC_ENGINE,
  similarTo: "",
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
  tags: [],
  color: "",
  excluded: [],
};

const BYTES_PER_MB = 1024 * 1024;

function parsePositive(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** 只保留 `#` + 最多 6 位十六进制；无效输入直接清空，不把 400 送到服务端。 */
export function sanitizeHex(raw: string): string {
  const digits = raw
    .replace(/^#+/, "")
    .replace(/[^0-9a-fA-F]/g, "")
    .slice(0, 6)
    .toLowerCase();
  return digits ? `#${digits}` : "";
}

/** 扩展名规范化：去点、去空白、转小写。 */
export function normalizeExtension(raw: string): string {
  return raw.trim().replace(/^\.+/, "").toLowerCase();
}

/** extensions 中「完整覆盖」的大类（整组后缀都在选中列表里）。 */
export function fullKindsOf(extensions: string[]): MediaKind[] {
  const set = new Set(extensions);
  return MEDIA_KINDS.filter((kind) => {
    const group = MEDIA_KIND_EXTENSIONS[kind];
    return group.length > 0 && group.every((ext) => set.has(ext));
  });
}

/** 不属于任何完整大类的零散后缀。 */
export function looseExtensionsOf(extensions: string[]): string[] {
  const full = fullKindsOf(extensions);
  const covered = new Set(full.flatMap((kind) => MEDIA_KIND_EXTENSIONS[kind]));
  return extensions.filter((ext) => !covered.has(ext));
}

/** 面板里“有内容”的判断，空串/空数组都算没填。 */
export function isFilterEmpty(filter: LibraryFilter): boolean {
  // engine / searchMode / excluded 不算条件：它们只是检索选项，不限制结果集合。
  return (
    filter.query.trim() === "" &&
    filter.similarTo.trim() === "" &&
    filter.extensions.length === 0 &&
    filter.minWidth.trim() === "" &&
    filter.maxWidth.trim() === "" &&
    filter.minHeight.trim() === "" &&
    filter.maxHeight.trim() === "" &&
    filter.minLongEdge.trim() === "" &&
    filter.maxLongEdge.trim() === "" &&
    filter.ratings.length === 0 &&
    filter.orientations.length === 0 &&
    filter.minDuration.trim() === "" &&
    filter.maxDuration.trim() === "" &&
    filter.minSize.trim() === "" &&
    filter.maxSize.trim() === "" &&
    filter.modifiedWithin === "" &&
    filter.modifiedAfter.trim() === "" &&
    filter.modifiedBefore.trim() === "" &&
    filter.usageStatus === "" &&
    filter.platformSource.trim() === "" &&
    filter.tags.length === 0 &&
    filter.color === ""
  );
}

/** 是否启用了修改日期筛选（快捷区间或自定义起止任一）。 */
export function hasModifiedFilter(filter: LibraryFilter): boolean {
  return (
    filter.modifiedWithin !== "" ||
    filter.modifiedAfter.trim() !== "" ||
    filter.modifiedBefore.trim() !== ""
  );
}

/** 角标数字：按“条件段”数，标签逐个算，避免只显示 1 让人以为漏了。 */
export function countActiveFilters(filter: LibraryFilter): number {
  let count = 0;
  if (filter.extensions.length > 0) count += 1;
  if (filter.ratings.length > 0) count += 1;
  if (filter.orientations.length > 0) count += 1;
  if (filter.minWidth.trim() || filter.maxWidth.trim()) count += 1;
  if (filter.minHeight.trim() || filter.maxHeight.trim()) count += 1;
  if (filter.minLongEdge.trim() || filter.maxLongEdge.trim()) count += 1;
  if (filter.minDuration.trim() || filter.maxDuration.trim()) count += 1;
  if (filter.minSize.trim() || filter.maxSize.trim()) count += 1;
  if (hasModifiedFilter(filter)) count += 1;
  if (filter.usageStatus !== "") count += 1;
  if (filter.platformSource.trim()) count += 1;
  count += filter.tags.length;
  if (filter.color) count += 1;
  return count;
}

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function endOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

/** 严格解析 YYYY-MM-DD 为本地日期；非法日期返回 null。 */
export function parseLocalDate(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!LOCAL_DATE_RE.test(trimmed)) return null;
  const [year, month, day] = trimmed.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/**
 * 修改日期条件 → 请求里的 `modified_after` / `modified_before`（RFC3339 UTC）。
 * 快捷区间在提交时按当前时间换算；自定义区间按本地自然日取首尾。
 */
export function resolveModifiedRange(filter: LibraryFilter): {
  after?: string;
  before?: string;
} {
  const now = new Date();
  if (filter.modifiedWithin === "today") {
    return { after: startOfLocalDay(now).toISOString() };
  }
  if (filter.modifiedWithin === "7d") {
    return { after: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString() };
  }
  if (filter.modifiedWithin === "30d") {
    return { after: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString() };
  }
  if (filter.modifiedWithin === "year") {
    return { after: new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0).toISOString() };
  }
  const afterDate = parseLocalDate(filter.modifiedAfter);
  const beforeDate = parseLocalDate(filter.modifiedBefore);
  const range: { after?: string; before?: string } = {};
  if (afterDate) range.after = startOfLocalDay(afterDate).toISOString();
  if (beforeDate) range.before = endOfLocalDay(beforeDate).toISOString();
  return range;
}

/** 表单 → 服务端筛选条件（不含分页与排序）。 */
export function filterToCondition(filter: LibraryFilter): FilterCondition {
  const condition: FilterCondition = {};

  const query = filter.query.trim();
  const similarTo = filter.similarTo.trim();
  if (similarTo) {
    condition.similar_to_asset_id = similarTo;
  } else if (query && filter.searchMode === "subtitle") {
    // 字幕 RAG：直接走字幕窗口向量，不走文件名 FTS。
    condition.semantic_query = query;
  } else if (query) {
    // 智能搜索：文件名 FTS 优先，零命中再由服务端兜底语义。
    condition.query = query;
    condition.search_field = "name";
    condition.semantic_query = query;
    condition.semantic_fallback = true;
  }

  if (filter.extensions.length > 0) {
    condition.extensions = [...filter.extensions];
  }

  const minWidth = parsePositive(filter.minWidth);
  const maxWidth = parsePositive(filter.maxWidth);
  if (minWidth !== undefined) condition.min_width = Math.round(minWidth);
  if (maxWidth !== undefined) condition.max_width = Math.round(maxWidth);

  const minHeight = parsePositive(filter.minHeight);
  const maxHeight = parsePositive(filter.maxHeight);
  if (minHeight !== undefined) condition.min_height = Math.round(minHeight);
  if (maxHeight !== undefined) condition.max_height = Math.round(maxHeight);

  const minLongEdge = parsePositive(filter.minLongEdge);
  const maxLongEdge = parsePositive(filter.maxLongEdge);
  if (minLongEdge !== undefined) condition.min_long_edge = Math.round(minLongEdge);
  if (maxLongEdge !== undefined) condition.max_long_edge = Math.round(maxLongEdge);

  if (filter.ratings.length > 0) {
    condition.ratings = [...filter.ratings];
  }
  if (filter.orientations.length > 0) {
    condition.orientations = [...filter.orientations];
  }

  const minDuration = parsePositive(filter.minDuration);
  const maxDuration = parsePositive(filter.maxDuration);
  if (minDuration !== undefined) condition.min_duration_ms = Math.round(minDuration * 1000);
  if (maxDuration !== undefined) condition.max_duration_ms = Math.round(maxDuration * 1000);

  const minSize = parsePositive(filter.minSize);
  const maxSize = parsePositive(filter.maxSize);
  if (minSize !== undefined) condition.min_file_size = Math.round(minSize * BYTES_PER_MB);
  if (maxSize !== undefined) condition.max_file_size = Math.round(maxSize * BYTES_PER_MB);

  const modified = resolveModifiedRange(filter);
  if (modified.after) condition.modified_after = modified.after;
  if (modified.before) condition.modified_before = modified.before;

  if (filter.usageStatus !== "") {
    condition.usage_status = Number(filter.usageStatus);
  }

  const source = filter.platformSource.trim();
  if (source) {
    condition.platform_source = source;
  }

  if (filter.tags.length > 0) {
    condition.tags = [...filter.tags];
  }

  const color = sanitizeHex(filter.color);
  if (color) {
    condition.color_dominant = color;
  }

  if (filter.excluded.length > 0) {
    const keys = Array.from(
      new Set(filter.excluded.map((group) => FILTER_GROUP_EXCLUDE_KEY[group])),
    );
    if (keys.length > 0) {
      condition.exclude = keys;
    }
  }

  // path_prefix / include_subfolders 由文件夹导航注入，不在面板编辑。

  return condition;
}

export function buildSearchRequest(
  filter: LibraryFilter,
  sort: SortField,
  order: SortOrder,
): SearchRequest {
  const request: SearchRequest = { ...filterToCondition(filter), sort, order };
  // 只有语义查询真正生效时才带引擎：字幕 RAG 恒走 subtitle；智能搜索用默认语义引擎兜底
  // （默认引擎被设为 subtitle 时回落 clip，避免智能搜索变成字幕搜索）。
  if (request.semantic_query) {
    request.semantic_engine =
      filter.searchMode === "subtitle"
        ? "subtitle"
        : filter.engine === "subtitle"
          ? "clip"
          : filter.engine;
  }
  return request;
}

/**
 * 归一化持久化的筛选条件：补新字段默认值，并把旧版 `kinds` 迁移为 `extensions`。
 * 用于预设读取，保证旧数据不会因为字段升级被读成半残。
 */
export function normalizeStoredFilter(raw: unknown): LibraryFilter {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<LibraryFilter> & {
    kinds?: unknown;
    /** 旧版字段：语义开关；升级后合并进 searchMode。 */
    semantic?: unknown;
  };
  const extensions = Array.isArray(input.extensions)
    ? Array.from(
        new Set(
          input.extensions
            .map((ext) => normalizeExtension(String(ext)))
            .filter((ext) => ext.length > 0),
        ),
      )
    : [];
  const ratings = Array.isArray(input.ratings)
    ? Array.from(
        new Set(
          input.ratings.filter(
            (value): value is number =>
              typeof value === "number" &&
              Number.isInteger(value) &&
              value >= 0 &&
              value <= 5,
          ),
        ),
      ).sort((a, b) => a - b)
    : [];
  const orientations = Array.isArray(input.orientations)
    ? ORIENTATION_OPTIONS.map((option) => option.value).filter((value) =>
        (input.orientations as string[]).includes(value),
      )
    : [];
  const excluded = Array.isArray(input.excluded)
    ? parseExcluded(input.excluded.join(","))
    : [];
  // 旧预设迁移：semantic=true + engine=subtitle 视为字幕搜索，其余统一走智能搜索。
  const searchMode: SearchMode =
    input.searchMode === "subtitle" || input.searchMode === "smart"
      ? input.searchMode
      : input.semantic === true && input.engine === "subtitle"
        ? "subtitle"
        : "smart";

  if (Array.isArray(input.kinds)) {
    for (const kind of input.kinds) {
      if (typeof kind === "string" && isMediaKind(kind)) {
        for (const ext of MEDIA_KIND_EXTENSIONS[kind]) {
          if (!extensions.includes(ext)) extensions.push(ext);
        }
      }
    }
  }

  return {
    ...EMPTY_FILTER,
    ...input,
    searchMode,
    extensions,
    ratings,
    orientations,
    tags: Array.isArray(input.tags) ? input.tags : [],
    excluded,
  };
}

// ============ URL ============

/**
 * 素材浏览视图；grid 是默认值，URL 里省略。
 * justified = 行高浮动/宽度自适应（Bing 风格）；masonry = 瀑布流。
 */
export type LibraryViewMode = "grid" | "list" | "justified" | "masonry";

const VIEW_MODES: readonly LibraryViewMode[] = ["grid", "list", "justified", "masonry"];

export interface LibraryUrlState {
  filter: LibraryFilter;
  sort: SortField;
  order: SortOrder;
  view: LibraryViewMode;
}

const SORT_FIELDS: SortField[] = ["created_at", "file_name", "file_size", "duration_ms"];

/**
 * URL 没带 view/sort/order 时的取值：来自设置页的「默认视图 / 默认排序」偏好。
 *
 * 用 localStorage 镜像而不是 React Query：这里是纯函数，深链与前进后退必须在同一帧
 * 得到稳定结果（见 lib/localPreferences.ts）。设置页保存时已同步写入两处。
 */
export function defaultUrlState(): Pick<LibraryUrlState, "view" | "sort" | "order"> {
  const rawView = readLocalPreference("ui.assets_default_view");
  const view = VIEW_MODES.find((mode) => mode === rawView) ?? "grid";
  const rawSort = readLocalPreference("ui.assets_default_sort");
  const preset = SORT_OPTIONS.find((option) => option.value === rawSort) ?? SORT_OPTIONS[0];
  return { view, sort: preset.sort, order: preset.order };
}

function readSort(params: URLSearchParams): {
  sort: SortField;
  order: SortOrder;
} {
  const rawSort = params.get("sort");
  const rawOrder = params.get("order");
  // 只有 sort/order 都没给时才用用户偏好；只给了 sort 时保持旧的 desc 语义。
  const fallback = defaultUrlState();
  const sort = SORT_FIELDS.find((field) => field === rawSort) ?? fallback.sort;
  const order: SortOrder =
    rawOrder === "asc"
      ? "asc"
      : rawOrder === "desc"
        ? "desc"
        : rawSort === null
          ? fallback.order
          : "desc";
  return { sort, order };
}

/**
 * 搜索方式解析：
 * - `mode=subtitle` → 字幕 RAG；
 * - 旧链接 `mode=semantic&engine=subtitle` → 字幕 RAG；
 * - 其余（含旧 `mode=semantic` + clip/text）统一回落智能搜索。
 */
function parseSearchMode(params: URLSearchParams): SearchMode {
  const mode = params.get("mode");
  if (mode === "subtitle") return "subtitle";
  if (mode === "semantic" && params.get("engine") === "subtitle") return "subtitle";
  return "smart";
}

function parseModifiedWithin(raw: string | null): "" | ModifiedWithin {
  return MODIFIED_WITHIN_OPTIONS.find((option) => option.value === raw)?.value ?? "";
}

function parseDateParam(raw: string | null): string {
  const trimmed = (raw ?? "").trim();
  return parseLocalDate(trimmed) ? trimmed : "";
}

function parseRatings(values: string[]): number[] {
  const result: number[] = [];
  for (const raw of values) {
    const value = Number(raw.trim());
    if (Number.isInteger(value) && value >= 0 && value <= 5 && !result.includes(value)) {
      result.push(value);
    }
  }
  return result.sort((a, b) => a - b);
}

function parseOrientations(values: string[]): Orientation[] {
  return ORIENTATION_OPTIONS.map((option) => option.value).filter((value) =>
    values.includes(value),
  );
}

function parseExcluded(raw: string | null): FilterGroup[] {
  if (!raw) return [];
  const names = new Set(raw.split(",").map((item) => item.trim()));
  const result: FilterGroup[] = [];
  for (const group of FILTER_GROUPS) {
    // kinds 与 extensions 共享同一底层字段，排除标志统一存 extensions。
    if (group === "kinds" || !names.has(group)) continue;
    result.push(group);
  }
  return result;
}

export function readUrlState(search: string): LibraryUrlState {
  const params = new URLSearchParams(search);

  // `type` 是类型快捷键（展开为整组后缀），`ext` 是具体后缀名；两者都落到 extensions。
  const extensionSet = new Set<string>();
  for (const raw of params.getAll("type")) {
    if (isMediaKind(raw)) {
      for (const ext of MEDIA_KIND_EXTENSIONS[raw]) {
        extensionSet.add(ext);
      }
    }
  }
  for (const raw of params.getAll("ext")) {
    const ext = normalizeExtension(raw);
    if (ext) extensionSet.add(ext);
  }

  return {
    filter: {
      query: params.get("q") ?? "",
      searchMode: parseSearchMode(params),
      // 只认清单内的值；非法值 / 缺省回到用户默认引擎（与服务端宽松解析一致）。
      engine: parseEngine(params.get("engine")),
      similarTo: params.get("similar") ?? "",
      extensions: Array.from(extensionSet),
      minWidth: params.get("minw") ?? "",
      maxWidth: params.get("maxw") ?? "",
      minHeight: params.get("minh") ?? "",
      maxHeight: params.get("maxh") ?? "",
      minLongEdge: params.get("minle") ?? "",
      maxLongEdge: params.get("maxle") ?? "",
      ratings: parseRatings(params.getAll("rating")),
      orientations: parseOrientations(params.getAll("shape")),
      minDuration: params.get("mind") ?? "",
      maxDuration: params.get("maxd") ?? "",
      minSize: params.get("mins") ?? "",
      maxSize: params.get("maxs") ?? "",
      modifiedWithin: parseModifiedWithin(params.get("mtime")),
      modifiedAfter: parseDateParam(params.get("after")),
      modifiedBefore: parseDateParam(params.get("before")),
      usageStatus: params.get("status") ?? "",
      platformSource: params.get("src") ?? "",
      tags: params.getAll("tag"),
      color: sanitizeHex(params.get("color") ?? ""),
      excluded: parseExcluded(params.get("exclude")),
    },
    ...readSort(params),
    view: VIEW_MODES.find((mode) => mode === params.get("view")) ?? defaultUrlState().view,
  };
}

export function urlStateToParams(state: LibraryUrlState): URLSearchParams {
  const params = new URLSearchParams();
  const { filter } = state;

  if (filter.query.trim()) {
    params.set("q", filter.query.trim());
  }
  if (filter.searchMode === "subtitle") {
    params.set("mode", "subtitle");
  } else if (filter.engine !== defaultEngine() && filter.engine !== "subtitle") {
    // 省略的是用户默认引擎；偏好改了之后裸 URL 不该再被旧值覆盖。
    params.set("engine", filter.engine);
  }
  if (filter.similarTo.trim()) params.set("similar", filter.similarTo.trim());

  // 完整大类写 `type`（简洁且兼容旧 URL），零散后缀写 `ext`。
  for (const kind of fullKindsOf(filter.extensions)) params.append("type", kind);
  for (const ext of looseExtensionsOf(filter.extensions)) params.append("ext", ext);

  if (filter.minWidth.trim()) params.set("minw", filter.minWidth.trim());
  if (filter.maxWidth.trim()) params.set("maxw", filter.maxWidth.trim());
  if (filter.minHeight.trim()) params.set("minh", filter.minHeight.trim());
  if (filter.maxHeight.trim()) params.set("maxh", filter.maxHeight.trim());
  if (filter.minLongEdge.trim()) params.set("minle", filter.minLongEdge.trim());
  if (filter.maxLongEdge.trim()) params.set("maxle", filter.maxLongEdge.trim());
  for (const rating of filter.ratings) params.append("rating", String(rating));
  for (const orientation of filter.orientations) params.append("shape", orientation);
  if (filter.minDuration.trim()) params.set("mind", filter.minDuration.trim());
  if (filter.maxDuration.trim()) params.set("maxd", filter.maxDuration.trim());
  if (filter.minSize.trim()) params.set("mins", filter.minSize.trim());
  if (filter.maxSize.trim()) params.set("maxs", filter.maxSize.trim());
  if (filter.modifiedWithin) {
    params.set("mtime", filter.modifiedWithin);
  } else {
    if (parseLocalDate(filter.modifiedAfter)) params.set("after", filter.modifiedAfter.trim());
    if (parseLocalDate(filter.modifiedBefore)) params.set("before", filter.modifiedBefore.trim());
  }
  if (filter.usageStatus !== "") params.set("status", filter.usageStatus);
  if (filter.platformSource.trim()) params.set("src", filter.platformSource.trim());
  for (const tag of filter.tags) params.append("tag", tag);
  if (filter.color) params.set("color", filter.color);
  if (filter.excluded.length > 0) params.set("exclude", filter.excluded.join(","));

  // 省略的是"当前用户默认值"而非写死的 grid/created_at，否则用户手动切回默认视图时
  // URL 不带参数，刷新会被再次套上偏好值。
  const defaults = defaultUrlState();
  if (state.sort !== defaults.sort) params.set("sort", state.sort);
  if (state.order !== defaults.order) params.set("order", state.order);
  if (state.view !== defaults.view) params.set("view", state.view);

  return params;
}

// 写 URL 由路由层负责（`navigate(..., { replace: true })`）：
// 直接改 window.history 在 Tauri 的 HashRouter 下会把 hash 冲掉。
