export type SniffKind = "img" | "video" | "audio" | "other";

export interface SniffedItem {
  url: string;
  kind: SniffKind;
  name: string;
  size: number;
  pageUrl: string;
  /** 缩略图回填的尺寸（分辨率筛选用）。 */
  width?: number | null;
  height?: number | null;
}

export type IngestStatus = "idle" | "running" | "done" | "error";

/** 入库状态 + 失败原因（卡片 / toast 展示）。 */
export interface IngestState {
  phase: IngestStatus;
  message?: string;
}

export interface ProbeFormatView {
  format_id: string;
  selector: string;
  label: string;
  height?: number | null;
  filesize?: number | null;
  vcodec?: string | null;
  protocol?: string | null;
}

export interface ProbeResultView {
  kind: string;
  route: "import" | "collect" | string;
  url: string;
  canonical_url: string;
  title: string;
  uploader?: string | null;
  duration_ms?: number | null;
  thumbnail_url?: string | null;
  provider?: string | null;
  formats: ProbeFormatView[];
  cached?: boolean;
  elapsed_ms?: number;
  is_playlist?: boolean;
  entry_count?: number;
}

export type ProbeEntryState = "pending" | "ok" | "error";

export interface ProbeEntry {
  url: string;
  referer: string;
  seq: number;
  state: ProbeEntryState;
  result: ProbeResultView | null;
  error: string | null;
  selector: string;
  at: number;
}

export type SizeFilter = "all" | "small" | "medium" | "large" | "xl" | "custom";
export type ResolutionFilter = "all" | "720" | "1080" | "2k" | "custom";
export type OrientationFilter = "all" | "landscape" | "portrait" | "square";
export type SortKey = "default" | "size" | "dimensions";

export interface MediaFilter {
  kind: SniffKind | "all";
  resolution: ResolutionFilter;
  /** resolution=custom 时：短边下限（px）。 */
  minEdge: number;
  size: SizeFilter;
  /** size=custom 时：体积下限（字节）。 */
  minSize: number;
  orientation: OrientationFilter;
  hideTiny: boolean;
}

export const DEFAULT_FILTER: MediaFilter = {
  kind: "all",
  resolution: "all",
  minEdge: 720,
  size: "all",
  minSize: 100 * 1024,
  orientation: "all",
  /** 页内小图标很多，默认藏掉噪音。 */
  hideTiny: true,
};

/** 短边低于此值视为小图。 */
export const TINY_EDGE = 64;

/** 选中作用域：视图/筛选一变就清空勾选，避免和类型切换打架。 */
export function selectionScopeKey(filter: MediaFilter, sort: SortKey): string {
  return [
    filter.kind,
    filter.resolution,
    filter.minEdge,
    filter.size,
    filter.minSize,
    filter.orientation,
    filter.hideTiny ? 1 : 0,
    sort,
  ].join("|");
}

export function filterIsDirty(filter: MediaFilter, sort: SortKey): boolean {
  return (
    filter.resolution !== DEFAULT_FILTER.resolution ||
    filter.size !== DEFAULT_FILTER.size ||
    filter.orientation !== DEFAULT_FILTER.orientation ||
    filter.hideTiny !== DEFAULT_FILTER.hideTiny ||
    (filter.resolution === "custom" && filter.minEdge !== DEFAULT_FILTER.minEdge) ||
    (filter.size === "custom" && filter.minSize !== DEFAULT_FILTER.minSize) ||
    sort !== "default"
  );
}

declare global {
  interface Window {
    __HDM_MOUNT_SNIFF_OVERLAY__?: (label: string) => void;
    __HDM_SNIFF_OVERLAY_MOUNTED__?: boolean;
    __HDM_SNIFF_INGEST_RESULT__?: (payload: {
      url: string;
      ok: boolean;
      message?: string;
    }) => void;
    __HDM_SNIFF_PROBE_RESULT__?: (payload: {
      url: string;
      ok: boolean;
      message?: string;
      result?: ProbeResultView | null;
    }) => void;
    __HDM_TOOL_RESULT__?: (payload: { ok: boolean; message?: string }) => void;
    __HDM_CAPTURE_RPC__?: (msg: {
      id: string;
      op: string;
      args?: unknown;
    }) => void;
    __TAURI__?: {
      event?: {
        emit: (name: string, payload?: unknown) => void;
        listen: (
          name: string,
          handler: (event: { payload: unknown }) => void,
        ) => Promise<() => void>;
      };
    };
  }
}

export {};
