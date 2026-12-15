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
import { AssetCard, CARD_GAP, CARD_HEIGHT } from "./AssetCard";
import { useMarqueeSelection } from "./useMarqueeSelection";

/** 卡片最小宽度：决定一行放几列（1200 宽窗口约 5 列）。 */
const MIN_CARD_WIDTH = 180;
/** 行高 = 卡片高 + 行间距，虚拟滚动按这个固定值估算。 */
const ROW_HEIGHT = CARD_HEIGHT + CARD_GAP;
const SKELETON_COUNT = 12;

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

  // 左右各 20px 的内边距要减掉，否则最后一个卡片会被挤出可视区。
  const usableWidth = Math.max(0, contentWidth - 40);
  const columns = Math.max(1, Math.floor((usableWidth + CARD_GAP) / (MIN_CARD_WIDTH + CARD_GAP)));
  const rowCount = Math.ceil(assets.length / columns);

  // oxlint-disable-next-line react/incompatible-library -- useVirtualizer 内部可变，属已知误报
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 3,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();

  // 框选：虚拟内容层既是坐标原点，也是鼠标按下的挂载点。
  const contentRef = useRef<HTMLDivElement>(null);
  const { marquee, previewIds, onMouseDown } = useMarqueeSelection({
    enabled: Boolean(onMarqueeSelect),
    scrollRef,
    contentRef,
    columns,
    cardHeight: CARD_HEIGHT,
    gap: CARD_GAP,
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
    <div ref={scrollRef} className="h-full overflow-y-auto px-5 py-5" onMouseDown={onMouseDown}>
      {isLoading && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3.5">
          {Array.from({ length: SKELETON_COUNT }, (_, index) => (
            <Skeleton key={index} className="h-[196px] w-full rounded-xl" />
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
                    height: CARD_HEIGHT,
                    transform: `translateY(${row.start}px)`,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    gap: CARD_GAP,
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
