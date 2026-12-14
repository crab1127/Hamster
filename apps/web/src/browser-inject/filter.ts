import type {
  MediaFilter,
  OrientationFilter,
  ResolutionFilter,
  SizeFilter,
  SniffedItem,
  SniffKind,
  SortKey,
} from "./types";
import { TINY_EDGE } from "./types";

export function isTiny(item: SniffedItem): boolean {
  const w = item.width ?? null;
  const h = item.height ?? null;
  if (w == null || h == null || w <= 0 || h <= 0) return false;
  return Math.min(w, h) < TINY_EDGE;
}

function sizeBucket(size: number): Exclude<SizeFilter, "all" | "custom"> | null {
  if (!size || size <= 0) return null;
  if (size < 100 * 1024) return "small";
  if (size < 1024 * 1024) return "medium";
  if (size < 10 * 1024 * 1024) return "large";
  return "xl";
}

function resolutionFloor(res: ResolutionFilter, minEdge: number): number | null {
  switch (res) {
    case "720":
      return 720;
    case "1080":
      return 1080;
    case "2k":
      return 1440;
    case "custom":
      return minEdge > 0 ? minEdge : null;
    default:
      return null;
  }
}

function orientationOf(item: SniffedItem): OrientationFilter | null {
  const w = item.width ?? null;
  const h = item.height ?? null;
  if (w == null || h == null || w <= 0 || h <= 0) return null;
  const ratio = w / h;
  if (ratio > 1.05) return "landscape";
  if (ratio < 0.95) return "portrait";
  return "square";
}

export function filterMedia(items: SniffedItem[], filter: MediaFilter): SniffedItem[] {
  const edgeFloor = resolutionFloor(filter.resolution, filter.minEdge);

  return items.filter((item) => {
    if (filter.kind !== "all" && item.kind !== filter.kind) return false;
    if (filter.hideTiny && isTiny(item)) return false;

    if (edgeFloor != null) {
      const w = item.width ?? null;
      const h = item.height ?? null;
      // 未知尺寸不过滤。
      if (w != null && h != null && w > 0 && h > 0) {
        if (Math.min(w, h) < edgeFloor) return false;
      }
    }

    if (filter.size === "custom") {
      if (item.size > 0 && item.size < filter.minSize) return false;
    } else if (filter.size !== "all") {
      const bucket = sizeBucket(item.size);
      if (bucket != null && bucket !== filter.size) return false;
    }

    if (filter.orientation !== "all") {
      const ori = orientationOf(item);
      if (ori != null && ori !== filter.orientation) return false;
    }

    return true;
  });
}

export function sortMedia(items: SniffedItem[], sort: SortKey): SniffedItem[] {
  if (sort === "default") return items;
  const next = [...items];
  if (sort === "size") {
    next.sort((a, b) => (b.size || 0) - (a.size || 0));
  } else if (sort === "dimensions") {
    next.sort((a, b) => {
      const aa = (a.width ?? 0) * (a.height ?? 0);
      const bb = (b.width ?? 0) * (b.height ?? 0);
      return bb - aa;
    });
  }
  return next;
}

export function countByKind(items: SniffedItem[]): Record<SniffKind | "all", number> {
  const base: Record<SniffKind | "all", number> = {
    all: items.length,
    img: 0,
    video: 0,
    audio: 0,
    other: 0,
  };
  for (const item of items) {
    base[item.kind] += 1;
  }
  return base;
}

/** 类型视图计数：在「其它筛选」生效后、换 kind 之前的基数上统计。 */
export function countByKindWithFilters(
  items: SniffedItem[],
  filter: MediaFilter,
): Record<SniffKind | "all", number> {
  const withoutKind: MediaFilter = { ...filter, kind: "all" };
  return countByKind(filterMedia(items, withoutKind));
}
