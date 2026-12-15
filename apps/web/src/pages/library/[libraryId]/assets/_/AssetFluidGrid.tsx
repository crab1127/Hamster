import { translate } from "@/i18n";
import { useCallback, type MouseEvent, type ReactNode } from "react";
import { Skeleton } from "@hdm/ui/components/skeleton";
import {
  FluidGrid,
  type FluidGridMode,
} from "@/components/fluidGrid";
import type { AssetDTO } from "@/api/types";
import { AssetImmersiveCard } from "./AssetImmersiveCard";

/** 与 AssetGridProps 对齐，LibraryView 可原样透传。 */
export interface AssetFluidGridProps {
  assets: AssetDTO[];
  mode: FluidGridMode;
  total: number;
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  onLoadMore: () => void;
  baseUrl?: string;
  selectedIds: ReadonlySet<string>;
  activeId?: string | null;
  onSelect: (id: string, event: MouseEvent) => void;
  onOpen?: (id: string) => void;
  wrapAssetMenu?: (asset: AssetDTO, card: ReactNode) => ReactNode;
  onMarqueeSelect?: (ids: string[], additive: boolean) => void;
  onClearSelection?: () => void;
  emptyAction?: ReactNode;
  filtered?: boolean;
  onClearFilter?: () => void;
}

/** 无宽高（链接/摘录/未分析文件）时的占位宽高比。 */
const FALLBACK_ASPECT = 1.5;

const getAspect = (asset: AssetDTO): number => {
  if (asset.kind && asset.kind !== "file") {
    return FALLBACK_ASPECT;
  }
  if (asset.width && asset.height && asset.width > 0 && asset.height > 0) {
    return asset.width / asset.height;
  }
  return FALLBACK_ASPECT;
};

const getKey = (asset: AssetDTO): string => asset.id;

/**
 * 资产库流体网格适配层：Justified（行高浮动、宽度自适应）/ Masonry（瀑布流）。
 * 布局、虚拟化、框选由通用 FluidGrid 负责；这里只装配卡片与右键菜单。
 */
export function AssetFluidGrid({
  assets,
  mode,
  total,
  isLoading,
  isFetchingNextPage,
  hasNextPage,
  onLoadMore,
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
}: AssetFluidGridProps) {
  const renderItem = useCallback(
    (
      asset: AssetDTO,
      ctx: { selected: boolean; active: boolean },
    ) => {
      const dragIds = ctx.selected && selectedIds.size > 0 ? [...selectedIds] : [asset.id];
      const card = (
        <AssetImmersiveCard
          asset={asset}
          baseUrl={baseUrl}
          selected={ctx.selected}
          active={ctx.active}
          dragIds={dragIds}
          onSelect={onSelect}
          onOpen={onOpen}
        />
      );
      return wrapAssetMenu ? wrapAssetMenu(asset, card) : card;
    },
    [selectedIds, baseUrl, onSelect, onOpen, wrapAssetMenu],
  );

  const skeleton = (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
      {Array.from({ length: 12 }, (_, index) => (
        <Skeleton key={index} className="h-[200px] w-full rounded-xl" />
      ))}
    </div>
  );

  const empty = (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-5 py-5 text-center text-xs text-muted-foreground">
      <span>{filtered ? translate("试试换关键词，或清掉部分筛选。") : translate("在左侧边栏添加监控文件夹开始扫描。")}</span>
      {filtered && onClearFilter ? (
        <button
          type="button"
          className="rounded-lg border border-border bg-card px-3.5 py-1.5 text-xs shadow-sm transition-colors hover:bg-muted"
          onClick={onClearFilter}
        >
          {" "}{translate("清空筛选")}{" "}</button>
      ) : (
        emptyAction
      )}
    </div>
  );

  const footer = (
    <div className="flex h-10 items-center justify-center text-[11px] text-muted-foreground/80">
      {isFetchingNextPage
        ? translate("加载中…")
        : hasNextPage
          ? translate("已加载 {{p0}} / {{p1}}", { p0: assets.length, p1: total })
          : translate("已全部加载（{{p0}}）", { p0: total })}
    </div>
  );

  return (
    <FluidGrid
      items={assets}
      mode={mode}
      getKey={getKey}
      getAspect={getAspect}
      renderItem={renderItem}
      targetRowHeight={200}
      columnWidth={210}
      gap={12}
      minAspect={0.45}
      maxAspect={2.4}
      selectedIds={selectedIds}
      activeId={activeId}
      onMarqueeSelect={onMarqueeSelect}
      onClearSelection={onClearSelection}
      isLoading={isLoading}
      skeleton={skeleton}
      empty={empty}
      footer={footer}
      hasNextPage={hasNextPage}
      isFetchingNextPage={isFetchingNextPage}
      onLoadMore={onLoadMore}
    />
  );
}

/** 便捷包装：Justified 模式（行高浮动、宽度自适应）。 */
export function AssetJustifiedGrid(props: Omit<AssetFluidGridProps, "mode">) {
  return <AssetFluidGrid {...props} mode="justified" />;
}

/** 便捷包装：瀑布流模式。 */
export function AssetMasonryGrid(props: Omit<AssetFluidGridProps, "mode">) {
  return <AssetFluidGrid {...props} mode="masonry" />;
}
