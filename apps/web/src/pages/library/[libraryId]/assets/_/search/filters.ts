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

/** 类型多选按“媒体大类”给，展开成扩展名交给服务端（服务端只认扩展名）。 */
export type MediaKind = "image" | "video" | "audio";

/** 关键词搜索限定到哪一列（FTS 列过滤）；值域与服务端 `SearchField` 一一对应。 */
export type KeywordField = "all" | "name" | "description" | "tags";

export const MEDIA_KIND_EXTENSIONS: Record<MediaKind, string[]> = {
  image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "tiff", "tif", "heic"],
  video: ["mp4", "mov", "mkv", "webm", "avi", "m4v", "flv", "wmv"],
  audio: ["mp3", "wav", "flac", "aac", "m4a", "ogg", "opus", "wma"],
};

export const MEDIA_KIND_LABELS: Record<MediaKind, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
};

export const USAGE_STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "0", label: "未使用" },
  { value: "1", label: "已使用" },
  { value: "2", label: "已导出" },
] as const;

/** 排序复合值：URL 里拆成 `sort` + `order` 两个参数。 */
export const SORT_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
  sort: SortField;
  order: SortOrder;
}> = [
  { value: "created_at:desc", label: "最近导入", sort: "created_at", order: "desc" },
  { value: "created_at:asc", label: "最早导入", sort: "created_at", order: "asc" },
  { value: "file_name:asc", label: "名称 A→Z", sort: "file_name", order: "asc" },
  { value: "file_size:desc", label: "文件从大到小", sort: "file_size", order: "desc" },
  { value: "duration_ms:desc", label: "时长从长到短", sort: "duration_ms", order: "desc" },
];

export const DEFAULT_SORT: { sort: SortField; order: SortOrder } = {
  sort: "created_at",
  order: "desc",
};

/**
 * 语义引擎三选一：`clip` 看画面（迭代 14）、`text` 读 `description`（迭代 16）、
 * `subtitle` 读字幕窗口向量（迭代 22 / D-069）。三路向量空间不可比，只能选一路。
 */
export const SEMANTIC_ENGINES: ReadonlyArray<{
  value: SemanticEngine;
  label: string;
  hint: string;
}> = [
  { value: "clip", label: "视觉", hint: "用画面跨模态匹配（需已启用 Chinese-CLIP）" },
  { value: "text", label: "描述", hint: "用 description 文本向量匹配（需已启用 bge-small-zh）" },
  { value: "subtitle", label: "台词", hint: "用字幕窗口向量匹配（需已启用 bge-small-zh 且素材有字幕）" },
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

/** URL 里的字段值：只认清单内的，缺省 / 非法值回落 all（与服务端宽松解析一致）。 */
const KEYWORD_FIELDS: KeywordField[] = ["all", "name", "description", "tags"];

function parseField(raw: string | null): KeywordField {
  return KEYWORD_FIELDS.find((value) => value === raw) ?? "all";
}

export interface LibraryFilter {
  query: string;
  /** 关键词搜索限定字段；只在非语义模式下随 query 下发，`all` 表示全列匹配。 */
  field: KeywordField;
  /** 工具栏「语义」开关：true 时 query 走 semantic_query。 */
  semantic: boolean;
  /** 语义引擎：只在 semantic 时生效，URL 里非默认值才写（clip 是默认值）。 */
  engine: SemanticEngine;
  /** 以图找相似：素材 id。 */
  similarTo: string;
  kinds: MediaKind[];
  /** 宽度，px。 */
  minWidth: string;
  maxWidth: string;
  /** 时长，秒（提交时转 ms）。 */
  minDuration: string;
  maxDuration: string;
  /** 文件大小，MB（提交时转 bytes）。 */
  minSize: string;
  maxSize: string;
  // "" | "0" | "1" | "2"
  usageStatus: string;
  platformSource: string;
  /** 标签名，AND 语义。 */
  tags: string[];
  /** `#rrggbb` 或其前缀。 */
  color: string;
}

export const EMPTY_FILTER: LibraryFilter = {
  query: "",
  field: "all",
  semantic: false,
  engine: DEFAULT_SEMANTIC_ENGINE,
  similarTo: "",
  kinds: [],
  minWidth: "",
  maxWidth: "",
  minDuration: "",
  maxDuration: "",
  minSize: "",
  maxSize: "",
  usageStatus: "",
  platformSource: "",
  tags: [],
  color: "",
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

/** 面板里“有内容”的判断，空串/空数组都算没填。 */
export function isFilterEmpty(filter: LibraryFilter): boolean {
  // engine 不算条件：它只是语义检索的实现选择，单独改引擎不该触发一次筛选。
  return (
    filter.query.trim() === "" &&
    !filter.semantic &&
    filter.similarTo.trim() === "" &&
    filter.kinds.length === 0 &&
    filter.minWidth.trim() === "" &&
    filter.maxWidth.trim() === "" &&
    filter.minDuration.trim() === "" &&
    filter.maxDuration.trim() === "" &&
    filter.minSize.trim() === "" &&
    filter.maxSize.trim() === "" &&
    filter.usageStatus === "" &&
    filter.platformSource.trim() === "" &&
    filter.tags.length === 0 &&
    filter.color === ""
  );
}

/** 角标数字：按“条件段”数，标签逐个算，避免只显示 1 让人以为漏了。 */
export function countActiveFilters(filter: LibraryFilter): number {
  let count = 0;
  if (filter.kinds.length > 0) count += 1;
  if (filter.minWidth.trim() || filter.maxWidth.trim()) count += 1;
  if (filter.minDuration.trim() || filter.maxDuration.trim()) count += 1;
  if (filter.minSize.trim() || filter.maxSize.trim()) count += 1;
  if (filter.usageStatus !== "") count += 1;
  if (filter.platformSource.trim()) count += 1;
  count += filter.tags.length;
  if (filter.color) count += 1;
  return count;
}

/** 表单 → 服务端筛选条件（不含分页与排序）。 */
export function filterToCondition(filter: LibraryFilter): FilterCondition {
  const condition: FilterCondition = {};

  const query = filter.query.trim();
  const similarTo = filter.similarTo.trim();
  if (similarTo) {
    condition.similar_to_asset_id = similarTo;
  } else if (query && filter.semantic) {
    condition.semantic_query = query;
  } else if (query) {
    condition.query = query;
    // 字段限定只在关键词分支生效；语义 / similar 由各自分支处理，不走 FTS。
    if (filter.field !== "all") {
      condition.search_field = filter.field;
    }
  }

  const extensions = filter.kinds.flatMap((kind) => MEDIA_KIND_EXTENSIONS[kind]);
  if (extensions.length > 0) {
    condition.extensions = extensions;
  }

  const minWidth = parsePositive(filter.minWidth);
  const maxWidth = parsePositive(filter.maxWidth);
  if (minWidth !== undefined) condition.min_width = Math.round(minWidth);
  if (maxWidth !== undefined) condition.max_width = Math.round(maxWidth);

  const minDuration = parsePositive(filter.minDuration);
  const maxDuration = parsePositive(filter.maxDuration);
  if (minDuration !== undefined) condition.min_duration_ms = Math.round(minDuration * 1000);
  if (maxDuration !== undefined) condition.max_duration_ms = Math.round(maxDuration * 1000);

  const minSize = parsePositive(filter.minSize);
  const maxSize = parsePositive(filter.maxSize);
  if (minSize !== undefined) condition.min_file_size = Math.round(minSize * BYTES_PER_MB);
  if (maxSize !== undefined) condition.max_file_size = Math.round(maxSize * BYTES_PER_MB);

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

  // path_prefix / include_subfolders 由文件夹导航注入，不在面板编辑。

  return condition;
}

export function buildSearchRequest(
  filter: LibraryFilter,
  sort: SortField,
  order: SortOrder,
): SearchRequest {
  const request: SearchRequest = { ...filterToCondition(filter), sort, order };
  // 只有语义查询真正生效时才带引擎：关键词 FTS 与 similar_to（服务端恒走 clip）都不需要。
  if (request.semantic_query) {
    request.semantic_engine = filter.engine;
  }
  return request;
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

export function readUrlState(search: string): LibraryUrlState {
  const params = new URLSearchParams(search);

  const kinds = params
    .getAll("type")
    .filter((value): value is MediaKind => value === "image" || value === "video" || value === "audio");

  return {
    filter: {
      query: params.get("q") ?? "",
      field: parseField(params.get("field")),
      semantic: params.get("mode") === "semantic",
      // 只认清单内的值；非法值 / 缺省回到用户默认引擎（与服务端宽松解析一致）。
      engine: parseEngine(params.get("engine")),
      similarTo: params.get("similar") ?? "",
      kinds,
      minWidth: params.get("minw") ?? "",
      maxWidth: params.get("maxw") ?? "",
      minDuration: params.get("mind") ?? "",
      maxDuration: params.get("maxd") ?? "",
      minSize: params.get("mins") ?? "",
      maxSize: params.get("maxs") ?? "",
      usageStatus: params.get("status") ?? "",
      platformSource: params.get("src") ?? "",
      tags: params.getAll("tag"),
      color: sanitizeHex(params.get("color") ?? ""),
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
    // 字段限定只在关键词模式下有意义；语义模式不写，保持 URL 干净。
    if (!filter.semantic && filter.field !== "all") params.set("field", filter.field);
  }
  if (filter.semantic) params.set("mode", "semantic");
  // 省略的是用户默认引擎；偏好改了之后裸 URL 不该再被旧值覆盖。
  if (filter.semantic && filter.engine !== defaultEngine()) {
    params.set("engine", filter.engine);
  }
  if (filter.similarTo.trim()) params.set("similar", filter.similarTo.trim());
  for (const kind of filter.kinds) params.append("type", kind);
  if (filter.minWidth.trim()) params.set("minw", filter.minWidth.trim());
  if (filter.maxWidth.trim()) params.set("maxw", filter.maxWidth.trim());
  if (filter.minDuration.trim()) params.set("mind", filter.minDuration.trim());
  if (filter.maxDuration.trim()) params.set("maxd", filter.maxDuration.trim());
  if (filter.minSize.trim()) params.set("mins", filter.minSize.trim());
  if (filter.maxSize.trim()) params.set("maxs", filter.maxSize.trim());
  if (filter.usageStatus !== "") params.set("status", filter.usageStatus);
  if (filter.platformSource.trim()) params.set("src", filter.platformSource.trim());
  for (const tag of filter.tags) params.append("tag", tag);
  if (filter.color) params.set("color", filter.color);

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
