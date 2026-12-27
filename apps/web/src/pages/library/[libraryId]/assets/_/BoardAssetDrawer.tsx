import { translate } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Image as ImageIcon, Loader2, Search, X } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { assetsApi, searchApi } from "@/api/assets";
import { FileIcon } from "@/components/FileIcon";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import type { AssetDTO } from "@/api/types";
import { HDM_ASSET_IDS_MIME } from "./virtualFolderTree";
import { useTags } from "@assets/_/hooks";
import {
  MEDIA_KIND_EXTENSIONS,
  MEDIA_KIND_LABELS,
  type MediaKind,
} from "@assets/_/search/filters";

const PAGE_SIZE = 60;
const KIND_CHIPS: readonly MediaKind[] = ["image", "video", "audio", "document"];
const MAX_TAG_CHIPS = 12;

interface BoardAssetDrawerProps {
  open: boolean;
  onClose: () => void;
  /** assetId -> 当前画布上的实例数。 */
  instanceCounts: ReadonlyMap<string, number>;
  onAdd: (assets: AssetDTO[]) => void;
  onLocate: (nodeId: string) => void;
  /** 每个 assetId 对应的首个节点 id，用于点击徽标定位。 */
  firstNodeByAsset: ReadonlyMap<string, string>;
}

/** 按需唤出的素材抽屉：搜索全库、点选插入视口中央、拖出落到指定点。 */
export function BoardAssetDrawer({
  open,
  onClose,
  instanceCounts,
  onAdd,
  onLocate,
  firstNodeByAsset,
}: BoardAssetDrawerProps) {
  const baseUrl = useApiBaseUrl();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [semantic, setSemantic] = useState(false);
  const [kind, setKind] = useState<MediaKind | null>(null);
  const [tagNames, setTagNames] = useState<string[]>([]);
  const tagsQuery = useTags();
  const tags = (tagsQuery.data ?? []).slice(0, MAX_TAG_CHIPS);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const hasFilters = Boolean(kind || tagNames.length > 0);
  const assets = useInfiniteQuery({
    queryKey: ["board-asset-drawer", debounced, semantic, kind, tagNames],
    queryFn: ({ pageParam, signal }) =>
      searchApi.search(
        {
          page: pageParam,
          page_size: PAGE_SIZE,
          sort: "created_at",
          order: "desc",
          ...(kind ? { extensions: MEDIA_KIND_EXTENSIONS[kind] } : {}),
          ...(tagNames.length > 0 ? { tags: tagNames } : {}),
          ...(debounced
            ? semantic
              ? { semantic_fallback: true, query: debounced }
              : { query: debounced }
            : {}),
        },
        signal,
      ),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page * last.page_size < last.total ? last.page + 1 : undefined,
    enabled: open,
    staleTime: 15_000,
  });

  const items = useMemo(
    () => assets.data?.pages.flatMap((page) => page.items) ?? [],
    [assets.data],
  );
  const total = assets.data?.pages[0]?.total ?? 0;

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 104,
    overscan: 8,
  });
  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (
      last &&
      last.index >= items.length - 8 &&
      assets.hasNextPage &&
      !assets.isFetchingNextPage
    ) {
      void assets.fetchNextPage();
    }
  }, [virtualItems, items.length, assets]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside
      aria-label={translate("素材抽屉")}
      className="flex w-72 shrink-0 flex-col border-r border-border bg-card/95 backdrop-blur"
    >
      <div className="flex items-center gap-1 border-b border-border px-3 py-2">
        <span className="text-xs font-semibold">{translate("素材抽屉")}</span>
        <span className="text-[10px] text-muted-foreground">
          {translate("共 {{p0}} 项", { p0: total })}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label={translate("关闭素材抽屉")}
          onClick={onClose}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>

      <div className="flex flex-col gap-1.5 border-b border-border px-2.5 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={translate("搜索素材名称、标签、描述…")}
            aria-label={translate("搜索素材")}
            className="h-8 w-full rounded-md border border-input bg-background pl-7 pr-2 text-xs outline-none focus-visible:border-ring"
          />
        </div>
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
          <label className="flex cursor-pointer items-center gap-1">
            <input
              type="checkbox"
              checked={semantic}
              onChange={(event) => setSemantic(event.target.checked)}
              className="size-3 accent-primary"
            />
            {translate("语义兜底")}
          </label>
          {hasFilters && (
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => {
                setKind(null);
                setTagNames([]);
              }}
            >
              {translate("清除筛选")}
            </button>
          )}
          <span className="ml-auto">{translate("拖入画布或点击插入")}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            aria-pressed={kind === null}
            onClick={() => setKind(null)}
            className={
              "h-5 rounded border px-1.5 text-[10px] transition-colors " +
              (kind === null
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:text-foreground")
            }
          >
            {translate("全部类型")}
          </button>
          {KIND_CHIPS.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={kind === item}
              onClick={() => setKind((previous) => (previous === item ? null : item))}
              className={
                "h-5 rounded border px-1.5 text-[10px] transition-colors " +
                (kind === item
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground")
              }
            >
              {MEDIA_KIND_LABELS[item]}
            </button>
          ))}
        </div>
        {tags.length > 0 && (
          <div className="flex max-h-12 flex-wrap gap-1 overflow-y-auto">
            {tags.map((tag) => {
              const active = tagNames.includes(tag.name);
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setTagNames((previous) =>
                      active
                        ? previous.filter((name) => name !== tag.name)
                        : [...previous, tag.name],
                    )
                  }
                  className={
                    "flex h-5 items-center gap-1 rounded border px-1.5 text-[10px] transition-colors " +
                    (active
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground hover:text-foreground")
                  }
                >
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: tag.color }}
                  />
                  <span className="max-w-16 truncate">{tag.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {assets.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {translate("加载素材中…")}
          </div>
        ) : items.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {translate("没有匹配的素材")}
          </p>
        ) : (
          <div
            className="relative w-full"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualItems.map((virtualRow) => {
              const asset = items[virtualRow.index];
              const count = instanceCounts.get(asset.id) ?? 0;
              const firstNodeId = firstNodeByAsset.get(asset.id);
              return (
                <div
                  key={asset.id}
                  className="absolute left-0 top-0 flex w-full items-center gap-2 rounded-lg border border-border/70 bg-background p-1.5 transition-colors hover:border-primary/50"
                  style={{
                    height: virtualRow.size,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(
                      HDM_ASSET_IDS_MIME,
                      JSON.stringify([asset.id]),
                    );
                    event.dataTransfer.effectAllowed = "copy";
                  }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    title={translate("点击插入视口中央")}
                    onClick={() => onAdd([asset])}
                  >
                    <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
                      {baseUrl && asset.has_thumbnail ? (
                        <img
                          src={assetsApi.thumbnailUrl(baseUrl, asset.id, "small")}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : asset.kind === "file" ? (
                        <FileIcon asset={asset} className="size-7" />
                      ) : (
                        <ImageIcon className="size-6 text-muted-foreground" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[11px] font-medium" title={asset.file_name}>
                        {asset.file_name}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {asset.extension ?? asset.kind ?? translate("文件")}
                      </p>
                    </div>
                  </button>
                  {count > 0 && firstNodeId && (
                    <button
                      type="button"
                      className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/20"
                      title={translate("定位到画布上已有节点")}
                      onClick={() => onLocate(firstNodeId)}
                    >
                      {translate("已放 {{p0}} 处", { p0: count })}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {assets.isFetchingNextPage && (
          <div className="flex justify-center py-2 text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
          </div>
        )}
      </div>
    </aside>
  );
}
