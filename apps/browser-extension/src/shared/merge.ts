import {
  canonicalUrl,
  fileNameOf,
  isUnimportableImage,
  kindFromResource,
  mediaId,
  SOURCE_RANK,
} from "./media";
import type { MediaItem, MediaResourceHint, NetworkSnapshot } from "./media";

/**
 * 三路数据源合并（D-064 / D-069）。
 *
 * 同一份文件常被三路同时看到：DOM 里有 `<img>`、`webRequest` 看到响应、`performance`
 * 记了一条账。合并键是「规范化 URL + 类型」，取各自最有价值的部分：
 * - 标签 / 尺寸 / 封面来自 DOM（人写的 alt 比文件名好认）
 * - 体积 / MIME 来自网络（DOM 拿不到）
 * - `performance` 只补前面两路都没覆盖到的地址（多半是缓存命中的历史请求）
 *
 * 顺序也按这个优先级：DOM 原始文档顺序在前，网络补充追加在后；`performance`
 * 补在最末，保证「页面从上到下」的阅读顺序不被网络请求的时间顺序打乱。
 */

/** 合并后还留着哪一路的来源标记，取最可信的那个（`shared/media.ts` 与后台共用）。 */

export interface MergedMedia {
  items: MediaItem[];
  /** 只在网络 / performance 里出现过的条数——即「DOM 里看不到、嗅探帮忙捞到的」。 */
  discovered: number;
}

/**
 * 两条同 URL 记录合并：缺失字段互补。
 *
 * 数值只有尺寸 / 时长取更大（同一条文件被以不同精度描述时取更全的），
 * **体积不取更大**：`performance` 的 `transferSize` 对 Range 请求只是一个片段的大小
 * （2MB 的视频可能只报 300B），而 `content-length` 才是文件本体。
 * 来源优先级已经决定了 `dst` 更可信，直接沿用 `dst` 的值。
 */
function mergeItem(dst: MediaItem, src: MediaItem): MediaItem {
  const max = (a: number | null, b: number | null): number | null => {
    if (a === null) {
      return b;
    }
    if (b === null) {
      return a;
    }
    return Math.max(a, b);
  };

  const better = SOURCE_RANK[dst.source] >= SOURCE_RANK[src.source];

  return {
    id: dst.id,
    kind: dst.kind,
    url: dst.url,
    thumbnailUrl: dst.thumbnailUrl ?? src.thumbnailUrl,
    posterUrl: dst.posterUrl ?? src.posterUrl,
    label: better ? dst.label || src.label : src.label || dst.label,
    width: max(dst.width, src.width),
    height: max(dst.height, src.height),
    duration: max(dst.duration, src.duration),
    size: dst.size ?? src.size,
    mime: dst.mime ?? src.mime,
    source: better ? dst.source : src.source,
    // 只要有一路说「解不了」就是解不了（AVIF 可能只在 DOM 的 srcset 或只在响应头里露头）。
    importable: dst.importable && src.importable,
    pageUrl: dst.pageUrl ?? src.pageUrl ?? null,
  };
}

/**
 * 合并三路结果。
 *
 * `snapshot` 为空（后台还没记录 / 这一页没有网络请求）时退化成 DOM + performance。
 */
export function mergeMedia(
  dom: MediaItem[],
  snapshot: NetworkSnapshot | null,
  resources: MediaResourceHint[],
): MergedMedia {
  const order: string[] = [];
  const byId = new Map<string, MediaItem>();
  let discovered = 0;

  /** 同一 `kind|url` 只留一条；首次出现时追加到末尾。 */
  const upsert = (item: MediaItem, countAsDiscovered: boolean) => {
    const url = canonicalUrl(item.url);
    const id = mediaId(item.kind, url);
    const normalized: MediaItem = { ...item, id, url };

    const existing = byId.get(id);
    if (existing) {
      byId.set(id, mergeItem(existing, normalized));
      return;
    }
    byId.set(id, normalized);
    order.push(id);
    if (countAsDiscovered) {
      discovered += 1;
    }
  };

  // 1. DOM：顺序即页面阅读顺序，必须最先落表。
  for (const item of dom) {
    upsert(item, false);
  }

  // 2. 网络：响应头里已经有类型与体积，直接照搬。
  for (const item of snapshot?.items ?? []) {
    upsert(item, true);
  }

  // 3. performance：无后缀的媒体靠 `initiatorType` 认，认不出才丢。
  for (const hint of resources) {
    const kind = kindFromResource(hint.url, hint.initiatorType);
    if (kind === null) {
      continue;
    }
    upsert(
      {
        id: mediaId(kind, hint.url),
        kind,
        url: hint.url,
        thumbnailUrl: null,
        posterUrl: null,
        label: fileNameOf(hint.url),
        width: null,
        height: null,
        duration: null,
        size: hint.size,
        mime: null,
        source: "performance",
        // 这一路没有响应头，只能靠后缀判；判不出就当作可入库（后面入库失败会有明确报错）。
        importable: !isUnimportableImage(hint.url, null),
        pageUrl: null,
      },
      true,
    );
  }

  return {
    items: order.map((id) => byId.get(id) as MediaItem),
    discovered,
  };
}
