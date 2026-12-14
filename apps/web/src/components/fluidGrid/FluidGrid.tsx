//! 通用流体网格：行高浮动（Justified）/ 瀑布流（Masonry）两种模式，共用一套
//! 预计算布局 + 虚拟裁剪 + 框选 + 无限滚动。不依赖任何业务类型，卡片由 renderItem 提供。

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { computeJustifiedLayout, computeMasonryLayout, type LayoutRect } from "./layout";
import { useVirtualWindow } from "./useVirtualWindow";
import { useMarqueeSelection } from "./useMarqueeSelection";

export type FluidGridMode = "justified" | "masonry";

export interface FluidGridProps<T> {
  items: readonly T[];
  mode: FluidGridMode;
  getKey: (item: T) => string;
  getAspect: (item: T) => number;
  renderItem: (
    item: T,
    ctx: { rect: LayoutRect<T>; selected: boolean; active: boolean },
  ) => ReactNode;

  /** 卡片间距。 */
  gap?: number;
  /** Justified 目标行高（图片区高度）。 */
  targetRowHeight?: number;
  /** Masonry 目标列宽。 */
  columnWidth?: number;
  /** 图片区之外附加高度（文字区）。 */
  extraHeight?: number;
  minAspect?: number;
  maxAspect?: number;
  /** 可视区上下额外渲染像素。 */
  overscan?: number;
  /** 容器内边距（左右）。 */
  paddingX?: number;

  selectedIds: ReadonlySet<string>;
  activeId?: string | null;
  onMarqueeSelect?: (ids: string[], additive: boolean) => void;
  onClearSelection?: () => void;

  isLoading?: boolean;
  skeleton?: ReactNode;
  empty?: ReactNode;
  footer?: ReactNode;

  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
}

const DEFAULTS = {
  gap: 12,
  targetRowHeight: 200,
  columnWidth: 220,
  extraHeight: 0,
  minAspect: 0.4,
  maxAspect: 2.6,
  overscan: 600,
  paddingX: 20,
} as const;

/**
 * 虚拟化流体网格。
 *
 * 关键点：布局矩形全部预计算，屏幕外的卡片不进 DOM；框选也走几何命中（传 rects），
 * 因此能正确选到滚动窗口之外、已被虚拟化隐藏的卡片。
 */
export function FluidGrid<T>({
  items,
  mode,
  getKey,
  getAspect,
  renderItem,
  gap = DEFAULTS.gap,
  targetRowHeight = DEFAULTS.targetRowHeight,
  columnWidth = DEFAULTS.columnWidth,
  extraHeight = DEFAULTS.extraHeight,
  minAspect = DEFAULTS.minAspect,
  maxAspect = DEFAULTS.maxAspect,
  overscan = DEFAULTS.overscan,
  paddingX = DEFAULTS.paddingX,
  selectedIds,
  activeId,
  onMarqueeSelect,
  onClearSelection,
  isLoading = false,
  skeleton,
  empty,
  footer,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
}: FluidGridProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { scrollTop, viewportHeight, containerWidth } = useVirtualWindow(scrollRef);

  // useVirtualWindow 取的是 contentRect.width（内容盒，已排除 padding），
  // 而 contentRef（w-full）的宽度正是它——布局直接用，不能再减 padding。
  const layoutWidth = Math.max(0, containerWidth);

  const aspectOf = useCallback((item: T) => getAspect(item), [getAspect]);

  const { rects, totalHeight } = useMemo(() => {
    const common = { aspectOf, gap, minAspect, maxAspect, extraHeight, containerWidth: layoutWidth };
    return mode === "justified"
      ? computeJustifiedLayout(items, { ...common, targetRowHeight })
      : computeMasonryLayout(items, { ...common, columnWidth });
  }, [items, mode, aspectOf, gap, minAspect, maxAspect, extraHeight, layoutWidth, targetRowHeight, columnWidth]);

  // 可见矩形：按 y 裁剪，上下各留 overscan。rects 已按 y 排序。
  const visible = useMemo(() => {
    const top = scrollTop - overscan;
    const bottom = scrollTop + viewportHeight + overscan;
    return rects.filter((rect) => rect.y + rect.height >= top && rect.y <= bottom);
  }, [rects, scrollTop, viewportHeight, overscan]);

  // 框选：传预计算矩形（含 id），几何命中覆盖被虚拟化的卡片。
  const marqueeRects = useMemo(
    () => rects.map((rect) => ({ id: getKey(rect.item), x: rect.x, y: rect.y, width: rect.width, height: rect.height })),
    [rects, getKey],
  );
  const { marquee, previewIds, onMouseDown } = useMarqueeSelection({
    enabled: Boolean(onMarqueeSelect),
    scrollRef,
    contentRef,
    rects: marqueeRects,
    contentWidth: layoutWidth,
    baseSelection: selectedIds,
    onSelect: (ids, additive) => onMarqueeSelect?.(ids, additive),
    onTapEmpty: onClearSelection,
  });

  // 接近底部就拉下一页（距离阈值取一屏）。
  useEffect(() => {
    if (!onLoadMore || !hasNextPage || isFetchingNextPage) {
      return;
    }
    // totalHeight=0 说明容器宽度还没测出来，跳过，否则会误触发连续翻页。
    if (
      totalHeight > 0 &&
      viewportHeight > 0 &&
      scrollTop + viewportHeight >= totalHeight - viewportHeight
    ) {
      onLoadMore();
    }
  }, [scrollTop, viewportHeight, totalHeight, hasNextPage, isFetchingNextPage, onLoadMore]);

  if (isLoading) {
    return (
      <div ref={scrollRef} className="h-full overflow-y-auto" style={{ padding: `20px ${paddingX}px` }}>
        {skeleton}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div ref={scrollRef} className="h-full overflow-y-auto">
        {empty}
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-y-auto"
      style={{ paddingLeft: paddingX, paddingRight: paddingX }}
      onMouseDown={onMouseDown}
    >
      <div ref={contentRef} className="relative w-full" style={{ height: totalHeight }}>
        {visible.map((rect) => {
          const key = getKey(rect.item);
          const selected = selectedIds.has(key) || previewIds.has(key);
          return (
            <div
              key={key}
              className="absolute"
              data-asset-id={key}
              style={{
                left: rect.x,
                top: rect.y,
                width: rect.width,
                height: rect.height,
              }}
            >
              {renderItem(rect.item, { rect, selected, active: key === activeId })}
            </div>
          );
        })}

        {marquee && (
          <div
            data-marquee="true"
            className="pointer-events-none absolute z-20 border border-primary/70 bg-primary/10"
            style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}
          />
        )}
      </div>
      {footer}
    </div>
  );
}
