import { translate } from "@/i18n";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@hdm/ui/components/empty";
import { Skeleton } from "@hdm/ui/components/skeleton";
import type { AssetDTO } from "@/api/types";
import { AssetCard, getCardMetrics } from "./AssetCard";
import { DEFAULT_ICON_SIZE } from "./selectionStore";
import { useMarqueeSelection } from "./useMarqueeSelection";

const SKELETON_COUNT = 12;
/** 左右各 16px 内边距。 */
const HORIZONTAL_PADDING = 16;

interface AssetGridProps {
  assets: AssetDTO[];
  total: number;
  /** 首屏加载中（还没有任何数据）。 */
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  onLoadMore: () => void;
  onRetry?: () => void;
  error?: string | null;
  baseUrl?: string;
  /** 图标大小滑块值（缩略图高度，px）；同时驱动列数、行高与框选几何。 */
  iconSize?: number;
  selectedIds: ReadonlySet<string>;
  /** 详情栏正在预览的素材 id（可选，用于卡片描边提示）。 */
  activeId?: string | null;
  onSelect: (id: string, event: MouseEvent) => void;
  /** 双击卡片 → 打开预览。 */
  onOpen?: (id: string) => void;
  /** 可选：把每张卡片包进右键菜单（菜单动作由上层实现）。 */
  wrapAssetMenu?: (asset: AssetDTO, card: ReactNode) => ReactNode;
  /** 可选：框选结束。additive 表示按住了 Ctrl/Cmd/Shift（并入已有选择）。 */
  onMarqueeSelect?: (ids: string[], additive: boolean) => void;
  /** 可选：在空白处单击（用于清空选择）。 */
  onClearSelection?: () => void;
  /** 空库时展示的操作（通常是“添加素材”）。 */
  emptyAction?: ReactNode;
  /** 是否处于“筛选中”：决定空态是“没有素材”还是“筛不出来”。 */
  filtered?: boolean;
  onClearFilter?: () => void;
}

export function AssetGrid({
  assets,
  total,
  isLoading,
  isFetchingNextPage,
  hasNextPage,
  onLoadMore,
  onRetry,
  error,
  baseUrl,
  iconSize = DEFAULT_ICON_SIZE,
  selectedIds,
  activeId,
  onSelect,
  onOpen,
  wrapAssetMenu,
  onMarqueeSelect,
  onClearSelection,
  emptyAction,
  filtered = false,
  onClearFilter,
}: AssetGridProps) {
  // 滚动容器必须始终挂载：ResizeObserver 只在挂载时绑一次，提前 return 会让宽度永远为 0。
  const scrollRef = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState(0);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setContentWidth(entry.contentRect.width);
      }
    });
    observer.observe(element);
    setContentWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  // 缩略图高、行高、间距与列宽同源：滑块一动，虚拟滚动和框选几何一起更新。
  const { thumbHeight, cardHeight, gap, minCellWidth } = getCardMetrics(iconSize);
  const rowHeight = cardHeight + gap;
  const usableWidth = Math.max(0, contentWidth - HORIZONTAL_PADDING * 2);
  const columns = Math.max(
    1,
    Math.floor((usableWidth + gap) / (minCellWidth + gap))
  );
  const rowCount = Math.ceil(assets.length / columns);

  // oxlint-disable-next-line react/incompatible-library -- useVirtualizer 内部可变，属已知误报
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 3,
  });

  // 图标尺寸变化后重新测量虚拟行高，避免沿用旧行高造成空白或重叠。
  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  const virtualRows = rowVirtualizer.getVirtualItems();

  // 框选：虚拟内容层既是坐标原点，也是鼠标按下的挂载点。
  const contentRef = useRef<HTMLDivElement>(null);
  const { marquee, previewIds, onMouseDown } = useMarqueeSelection({
    enabled: Boolean(onMarqueeSelect),
    scrollRef,
    contentRef,
    columns,
    cardHeight,
    gap,
    contentWidth: usableWidth,
    rowCount,
    idAt: (index) => assets[index]?.id,
    baseSelection: selectedIds,
    onSelect: (ids, additive) => onMarqueeSelect?.(ids, additive),
    onTapEmpty: onClearSelection,
  });

  // 滚到倒数第二行就开始拉下一页，避免用户看到底部空白。
  useEffect(() => {
    const last = virtualRows[virtualRows.length - 1];
    if (!last) {
      return;
    }
    if (last.index >= rowCount - 2 && hasNextPage && !isFetchingNextPage) {
      onLoadMore();
    }
  }, [virtualRows, rowCount, hasNextPage, isFetchingNextPage, onLoadMore]);

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-y-auto px-4 py-3"
      onMouseDown={onMouseDown}
    >
      {isLoading && (
        <div
          className="grid"
          style={{
            gridTemplateColumns: `repeat(${Math.max(1, columns)}, minmax(0, 1fr))`,
            gap,
          }}
        >
          {Array.from({ length: SKELETON_COUNT }, (_, index) => (
            <Skeleton key={index} className="w-full rounded-md" style={{ height: cardHeight }} />
          ))}
        </div>
      )}

      {!isLoading && error && assets.length === 0 && (
        <div className="flex h-full items-center justify-center">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{translate("素材加载失败")}</EmptyTitle>
              <EmptyDescription>{error}</EmptyDescription>
            </EmptyHeader>
            {onRetry && (
              <EmptyContent>
                <button
                  type="button"
                  className="rounded-lg border border-border bg-card px-3.5 py-1.5 text-xs shadow-sm transition-colors hover:bg-muted"
                  onClick={onRetry}
                >
                  {" "}{translate("重试")}{" "}</button>
              </EmptyContent>
            )}
          </Empty>
        </div>
      )}

      {!isLoading && !error && assets.length === 0 && (
        <div className="flex h-full items-center justify-center">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{filtered ? translate("没有结果") : translate("还没有素材")}</EmptyTitle>
              <EmptyDescription>
                {filtered
                  ? translate("试试换关键词，或清掉部分筛选。")
                  : translate("在左侧边栏添加监控文件夹开始扫描。")}
              </EmptyDescription>
            </EmptyHeader>
            {(filtered ? onClearFilter : undefined) && (
              <EmptyContent>
                <button
                  type="button"
                  className="rounded-lg border border-border bg-card px-3.5 py-1.5 text-xs shadow-sm transition-colors hover:bg-muted"
                  onClick={onClearFilter}
                >
                  {" "}{translate("清空筛选")}{" "}</button>
              </EmptyContent>
            )}
            {!filtered && emptyAction && <EmptyContent>{emptyAction}</EmptyContent>}
          </Empty>
        </div>
      )}

      {assets.length > 0 && (
        <>
          <div
            ref={contentRef}
            className="relative w-full"
            style={{ height: rowVirtualizer.getTotalSize() }}
          >
            {virtualRows.map((row) => {
              const start = row.index * columns;
              const rowAssets = assets.slice(start, start + columns);
              return (
                <div
                  key={row.key}
                  className="absolute left-0 top-0 grid w-full"
                  style={{
                    height: cardHeight,
                    transform: `translateY(${row.start}px)`,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    gap,
                  }}
                >
                  {rowAssets.map((asset) => {
                    // 框选过程中用预览集实时高亮，松手后由 selectedIds 接管。
                    const selected = selectedIds.has(asset.id) || previewIds.has(asset.id);
                    const dragIds =
                      selected && selectedIds.size > 0 ? [...selectedIds] : [asset.id];
                    const card = (
                      <AssetCard
                        asset={asset}
                        baseUrl={baseUrl}
                        thumbHeight={thumbHeight}
                        selected={selected}
                        active={asset.id === activeId}
                        dragIds={dragIds}
                        onSelect={onSelect}
                        onOpen={onOpen}
                      />
                    );
                    return (
                      <div
                        key={asset.id}
                        className="h-full min-h-0"
                        data-asset-id={asset.id}
                      >
                        {wrapAssetMenu ? wrapAssetMenu(asset, card) : card}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {marquee && (
              <div
                data-marquee="true"
                className="pointer-events-none absolute z-20 border border-primary/70 bg-primary/10"
                style={{
                  left: marquee.x,
                  top: marquee.y,
                  width: marquee.width,
                  height: marquee.height,
                }}
              />
            )}
          </div>

          <div className="flex h-10 items-center justify-center text-[11px] text-muted-foreground/80">
            {isFetchingNextPage
              ? translate("加载中…")
              : hasNextPage
                ? translate("已加载 {{p0}} / {{p1}}", { p0: assets.length, p1: total })
                : translate("已全部加载（{{p0}}）", { p0: total })}
          </div>
        </>
      )}
    </div>
  );
}
