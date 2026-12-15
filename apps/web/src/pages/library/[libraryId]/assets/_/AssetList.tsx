import { translate } from "@/i18n";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@hdm/ui/components/empty";
import { Skeleton } from "@hdm/ui/components/skeleton";
import { assetsApi } from "@/api/assets";
import type { AssetDTO } from "@/api/types";
import { FileIcon } from "@/components/FileIcon";
import { HDM_ASSET_IDS_MIME } from "@assets/_/virtualFolderTree";
import { formatBytes, formatDate, formatDuration, formatScore } from "@/lib/format";

/** 固定行高：虚拟滚动按这个值估算，不能因“列表就几列”改成不定高。 */
const ROW_HEIGHT = 52;
/** 有语义分数时在右侧多一列「相似度」，列宽与其他列一样固定，行高不变。 */
const COLUMNS = "28px 44px minmax(130px,1.5fr) 52px 72px 88px 52px 64px minmax(80px,1fr) 80px";
const SKELETON_COUNT = 12;

interface AssetListProps {
  assets: AssetDTO[];
  total: number;
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  onLoadMore: () => void;
  onRetry?: () => void;
  error?: string | null;
  baseUrl?: string;
  selectedIds: ReadonlySet<string>;
  /** 与网格共用：上层已实现单击开详情、Ctrl 切换、Shift 区间。 */
  onSelect: (id: string, event: MouseEvent) => void;
  /** 复选框只切选中，不开详情。 */
  onToggle: (id: string) => void;
  /** 双击行 → 打开预览。 */
  onOpen?: (id: string) => void;
  emptyAction?: ReactNode;
  filtered?: boolean;
  onClearFilter?: () => void;
}

/**
 * 虚拟化列表视图：一次只渲染可视行，多选/区间选择与网格共用上层 selectedIds。
 * 列表不做列宽拖拽、行内编辑（迭代 08 明确排除）。
 */
export function AssetList({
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
  onSelect,
  onToggle,
  onOpen,
  emptyAction,
  filtered = false,
  onClearFilter,
}: AssetListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line react/incompatible-library -- useVirtualizer 内部可变，属已知误报
  const virtualizer = useVirtualizer({
    count: assets.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 5,
  });
  const virtualRows = virtualizer.getVirtualItems();

  // 一页里只要有一条带分数，就整页按“语义结果”排版，避免逐行跳列。
  const hasScores = assets.some((asset) => asset.score !== undefined);
  const gridTemplate = hasScores ? `${COLUMNS} 64px` : COLUMNS;

  // 滚到倒数第二行就开始拉下一页，与 AssetGrid 一致。
  useEffect(() => {
    const last = virtualRows[virtualRows.length - 1];
    if (!last) {
      return;
    }
    if (last.index >= assets.length - 2 && hasNextPage && !isFetchingNextPage) {
      onLoadMore();
    }
  }, [virtualRows, assets.length, hasNextPage, isFetchingNextPage, onLoadMore]);

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto">
      <div
        className="sticky top-0 z-10 grid h-9 items-center gap-1.5 border-b border-border/70 bg-background/95 px-5 text-[11px] font-medium text-muted-foreground backdrop-blur-sm"
        style={{ gridTemplateColumns: gridTemplate }}
      >
        <span aria-label={translate("选择")} />
        <span>{translate("预览")}</span>
        <span>{translate("文件名")}</span>
        <span>{translate("格式")}</span>
        <span>{translate("大小")}</span>
        <span>{translate("分辨率")}</span>
        <span>{translate("时长")}</span>
        <span>{translate("状态")}</span>
        <span>{translate("标签")}</span>
        <span>{translate("创建时间")}</span>
        {hasScores && <span title={translate("语义相似度，越大越相似")}>{translate("相似度")}</span>}
      </div>

      {isLoading && (
        <div className="space-y-1 p-4">
          {Array.from({ length: SKELETON_COUNT }, (_, index) => (
            <Skeleton key={index} className="h-[44px] w-full rounded-lg" />
          ))}
        </div>
      )}

      {!isLoading && error && assets.length === 0 && (
        <div className="flex h-64 items-center justify-center">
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
        <div className="flex h-64 items-center justify-center">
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
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualRows.map((row) => {
              const asset = assets[row.index];
              if (!asset) {
                return null;
              }
              const selected = selectedIds.has(asset.id);
              const dragIds = selected && selectedIds.size > 0 ? [...selectedIds] : [asset.id];
              return (
                <div
                  key={row.key}
                  role="row"
                  draggable
                  aria-selected={selected}
                  onClick={(event) => onSelect(asset.id, event)}
                  onDoubleClick={() => onOpen?.(asset.id)}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(HDM_ASSET_IDS_MIME, JSON.stringify(dragIds));
                    event.dataTransfer.effectAllowed = "copy";
                  }}
                  className={`absolute left-0 top-0 grid w-full cursor-pointer items-center gap-1.5 border-b border-border/50 px-5 text-xs transition-colors hover:bg-accent/40 ${
                    selected ? "bg-primary/10" : ""
                  }`}
                  style={{
                    height: ROW_HEIGHT,
                    transform: `translateY(${row.start}px)`,
                    gridTemplateColumns: gridTemplate,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={translate("选择 {{p0}}", { p0: asset.file_name })}
                    checked={selected}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onChange={() => onToggle(asset.id)}
                    className="size-3.5"
                  />
                  <span className="flex size-10 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-muted">
                    {baseUrl && asset.has_thumbnail ? (
                      <img
                        src={assetsApi.thumbnailUrl(baseUrl, asset.id, "small")}
                        alt=""
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <FileIcon asset={asset} className="size-7" />
                    )}
                  </span>
                  <span className="truncate" title={asset.file_path}>
                    {asset.file_name}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {(asset.extension ?? "—").toUpperCase()}
                  </span>
                  <span className="text-muted-foreground">{formatBytes(asset.file_size)}</span>
                  <span className="text-muted-foreground">
                    {asset.width && asset.height ? `${asset.width}×${asset.height}` : "—"}
                  </span>
                  <span className="text-muted-foreground">{formatDuration(asset.duration_ms) ?? "—"}</span>
                  <span className="text-muted-foreground">
                    {asset.usage_status === 0 ? translate("未使用") : asset.usage_status === 1 ? translate("已使用") : translate("已导出")}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {asset.tags.map((tag) => tag.name).join("、") || "—"}
                  </span>
                  <span className="text-muted-foreground">{formatDate(asset.created_at) || "—"}</span>
                  {hasScores && (
                    <span className="tabular-nums text-muted-foreground" title={translate("语义相似度，越大越相似")}>
                      {formatScore(asset.score) ?? "—"}
                    </span>
                  )}
                </div>
              );
            })}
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
