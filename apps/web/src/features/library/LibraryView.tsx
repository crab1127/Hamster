import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookmarkPlus, LayoutGrid, List } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { Button } from "@hdm/ui/components/button";
import { collectionsApi, searchApi } from "@/api/assets";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import type { AssetDTO, SearchRequest } from "@/api/types";
import { AddAssetsButton } from "@/features/assets/AddAssetsButton";
import { AssetDetailDrawer } from "@/features/assets/AssetDetailDrawer";
import { AssetGrid } from "@/features/assets/AssetGrid";
import { AssetList } from "@/features/assets/AssetList";
import { SelectionBar } from "@/features/assets/SelectionBar";
import {
  queryKeys,
  useCollections,
  useLibraryAssets,
  useTags,
  type LibrarySource,
} from "@/features/assets/hooks";
import { collectionPath } from "@/features/library/paths";
import { FilterChips } from "@/features/search/FilterChips";
import { FilterPanel } from "@/features/search/FilterPanel";
import { SearchBar } from "@/features/search/SearchBar";
import {
  DEFAULT_SORT,
  EMPTY_FILTER,
  SORT_OPTIONS,
  buildSearchRequest,
  conditionToFilter,
  filterToCondition,
  isFilterEmpty,
  mergeFilter,
  readUrlState,
  urlStateToParams,
  type LibraryFilter,
} from "@/features/search/filters";
import { describeError } from "@/lib/errors";
import { toast } from "@hdm/ui/components/toast";

export type LibraryScope = "all" | "unused" | "used" | "collection";

interface LibraryViewProps {
  scope: LibraryScope;
}

/**
 * 素材库内容区：工具条 + 条件条 + 虚拟网格 + 选择条 + 详情抽屉。
 *
 * 视图（全部/未使用/已使用/集合）由**路由**决定，筛选条件由 URL 决定：
 * 集合条件来自集合定义，URL 里的条件是在其之上的附加条件。
 */
export function LibraryView({ scope }: LibraryViewProps) {
  const baseUrl = useApiBaseUrl();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id?: string }>();
  const queryClient = useQueryClient();

  const collectionId = scope === "collection" ? params.id : undefined;
  const collectionsQuery = useCollections();
  const tagsQuery = useTags();
  const collections = useMemo(() => collectionsQuery.data ?? [], [collectionsQuery.data]);
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);
  const collection = useMemo(
    () => (collectionId ? collections.find((item) => item.id === collectionId) : undefined),
    [collectionId, collections],
  );

  // URL 是筛选状态的唯一事实源（路由切换时组件重挂，所以初始化读当前 location）。
  const [urlState, setUrlState] = useState(() => readUrlState(location.search));
  const searchRef = useRef(location.search);

  // 自己写 URL 时不回声：只有外部（前进/后退）真的改了 search 才回填 state。
  useEffect(() => {
    if (location.search === searchRef.current) {
      return;
    }
    searchRef.current = location.search;
    setUrlState(readUrlState(location.search));
  }, [location.search]);

  useEffect(() => {
    const next = `?${urlStateToParams(urlState).toString()}`.replace(/\?$/, "");
    if (next === searchRef.current) {
      return;
    }
    searchRef.current = next;
    void navigate(`${location.pathname}${next}`, { replace: true });
  }, [location.pathname, navigate, urlState]);

  const collectionFilter = useMemo(
    () => (collection ? conditionToFilter(collection.filter) : null),
    [collection],
  );
  const effectiveFilter = useMemo(
    () => (collectionFilter ? mergeFilter(collectionFilter, urlState.filter) : urlState.filter),
    [collectionFilter, urlState.filter],
  );

  const forcedStatus = scope === "unused" ? 0 : scope === "used" ? 1 : undefined;
  const defaultSort =
    urlState.sort === DEFAULT_SORT.sort && urlState.order === DEFAULT_SORT.order;

  const source = useMemo<LibrarySource>(() => {
    if (forcedStatus === undefined && isFilterEmpty(effectiveFilter) && defaultSort) {
      return { kind: "all" };
    }
    const request = buildSearchRequest(effectiveFilter, urlState.sort, urlState.order);
    if (forcedStatus !== undefined) {
      request.usage_status = forcedStatus;
    }
    return { kind: "search", request };
  }, [defaultSort, effectiveFilter, forcedStatus, urlState.order, urlState.sort]);

  const query = useLibraryAssets(source);
  const assets: AssetDTO[] = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  const total = query.data?.pages[0]?.total ?? 0;
  const orderedIds = useMemo(() => assets.map((asset) => asset.id), [assets]);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [detailId, setDetailId] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [selectAllOpen, setSelectAllOpen] = useState(false);

  const anchorRef = useRef<string | null>(null);
  const assetsRef = useRef<AssetDTO[]>(assets);
  useEffect(() => {
    assetsRef.current = assets;
  }, [assets]);

  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    setSelectedIds(new Set());
  }, []);

  /** 单击 = 开详情；Ctrl/Cmd = 切换选中；Shift = 区间选中。 */
  const handleSelect = useCallback((id: string, event: MouseEvent) => {
    if (event.shiftKey) {
      const ids = assetsRef.current.map((asset) => asset.id);
      setSelectedIds((previous) => {
        const next = new Set(previous);
        const anchor = anchorRef.current ?? id;
        const from = ids.indexOf(anchor);
        const to = ids.indexOf(id);
        if (from >= 0 && to >= 0) {
          for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
            next.add(ids[index]);
          }
        } else {
          next.add(id);
        }
        return next;
      });
      return;
    }

    if (event.metaKey || event.ctrlKey) {
      setSelectedIds((previous) => {
        const next = new Set(previous);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      anchorRef.current = id;
      return;
    }

    setDetailId(id);
  }, []);

  /** 列表复选框：只切选中，不动 anchor，也不开详情。 */
  const handleToggle = useCallback((id: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const selectAllLoaded = useCallback(() => {
    setSelectedIds(new Set(assetsRef.current.map((asset) => asset.id)));
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      if (event.key === "Escape") {
        clearSelection();
      }
      if (!typing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        selectAllLoaded();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearSelection, selectAllLoaded]);

  const updateFilter = useCallback((patch: Partial<LibraryFilter>) => {
    anchorRef.current = null;
    setSelectedIds(new Set());
    setUrlState((previous) => ({ ...previous, filter: { ...previous.filter, ...patch } }));
  }, []);

  const resetFilter = useCallback(() => {
    setUrlState((previous) => ({ ...previous, filter: EMPTY_FILTER }));
  }, []);

  const changeSort = useCallback((value: string) => {
    const option = SORT_OPTIONS.find((item) => item.value === value);
    if (!option) {
      return;
    }
    setUrlState((previous) => ({ ...previous, sort: option.sort, order: option.order }));
  }, []);

  const saveCollection = useMutation({
    mutationFn: (name: string) =>
      collectionsApi.create({ name, filter: filterToCondition(effectiveFilter) }),
    onSuccess: (created) => {
      setSaveOpen(false);
      setSaveName("");
      setSaveError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections() });
      void navigate(collectionPath(created.id));
    },
    onError: (cause) => setSaveError(describeError(cause)),
  });

  /** 全选当前筛选结果：取 id 后交给 SelectionBar 分批批量；选择由 500 分批逻辑兜底。 */
  const selectAllResults = useMutation({
    mutationFn: () => {
      const request: SearchRequest = source.kind === "search" ? { ...source.request } : {};
      if (forcedStatus !== undefined) {
        request.usage_status = forcedStatus;
      }
      // 排序/分页对“选哪些”无影响，去掉以免和 ids 接口的稳定顺序混淆。
      delete request.sort;
      delete request.order;
      delete request.page;
      delete request.page_size;
      return searchApi.ids(request);
    },
    onSuccess: (response) => {
      anchorRef.current = null;
      setSelectedIds(new Set(response.ids));
      setSelectAllOpen(false);
      toast.add({
        title: "已选择全部结果",
        description: `已选中 ${response.total} 项，批量操作会按 500 条分批执行`,
        type: "success",
      });
    },
    onError: (cause) => {
      setSelectAllOpen(false);
      toast.add({ title: "全选失败", description: describeError(cause), type: "error" });
    },
  });

  const title =
    collection?.name ??
    (scope === "unused" ? "未使用" : scope === "used" ? "已使用" : "全部素材");
  const filtered = !isFilterEmpty(effectiveFilter) || forcedStatus !== undefined || Boolean(collection);
  const sortValue = `${urlState.sort}:${urlState.order}`;
  const knownSort = SORT_OPTIONS.some((option) => option.value === sortValue);
  const allLoadedSelected = assets.length > 0 && selectedIds.size === assets.length;

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-2.5">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">{title}</h1>
            <p className="text-[11px] text-muted-foreground">
              {query.isLoading
                ? "加载中…"
                : total > 0
                  ? `共 ${total} 个素材`
                  : filtered
                    ? "没有符合条件的素材"
                    : "没有素材"}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex border border-input" role="group" aria-label="视图模式">
              <button
                type="button"
                aria-label="网格视图"
                aria-pressed={urlState.view === "grid"}
                title="网格视图"
                onClick={() => setUrlState((previous) => ({ ...previous, view: "grid" }))}
                className={`flex h-8 w-8 items-center justify-center ${
                  urlState.view === "grid" ? "bg-foreground text-background" : "text-muted-foreground"
                }`}
              >
                <LayoutGrid className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="列表视图"
                aria-pressed={urlState.view === "list"}
                title="列表视图"
                onClick={() => setUrlState((previous) => ({ ...previous, view: "list" }))}
                className={`flex h-8 w-8 items-center justify-center ${
                  urlState.view === "list" ? "bg-foreground text-background" : "text-muted-foreground"
                }`}
              >
                <List className="size-3.5" aria-hidden />
              </button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={assets.length === 0}
              onClick={allLoadedSelected ? clearSelection : selectAllLoaded}
            >
              {allLoadedSelected ? "取消全选" : "全选已加载"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={total === 0 || selectAllResults.isPending}
              onClick={() => setSelectAllOpen(true)}
              title="选中当前筛选条件下的全部结果（跨页）"
            >
              {selectAllResults.isPending ? "选择中…" : `选择全部结果（${total}）`}
            </Button>
            <AddAssetsButton />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <SearchBar
            value={urlState.filter.query}
            onChange={(value) => updateFilter({ query: value })}
            className="w-full max-w-xs"
          />
          <FilterPanel
            filter={urlState.filter}
            onChange={updateFilter}
            onReset={resetFilter}
            tags={tags}
            tagsLoading={tagsQuery.isLoading}
          />
          <select
            value={sortValue}
            aria-label="排序方式"
            onChange={(event) => changeSort(event.target.value)}
            className="h-8 shrink-0 border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50"
          >
            {!knownSort && <option value={sortValue}>自定义排序</option>}
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            title={filtered ? "把当前条件存成集合" : "先设置筛选条件"}
            disabled={!filtered}
            onClick={() => {
              setSaveName(collection?.name ?? "");
              setSaveError(null);
              setSaveOpen(true);
            }}
          >
            <BookmarkPlus className="size-3.5" aria-hidden />
            存为集合
          </Button>

          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
            {query.isFetching ? "查询中…" : filtered ? "已应用筛选" : ""}
          </span>
        </div>
      </header>

      {collection && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-4 py-1.5 text-[11px]">
          <span className="text-muted-foreground">集合条件</span>
          <span className="truncate font-medium">{collection.name}</span>
          <span className="text-muted-foreground">
            （下方搜索与筛选只在本集合内继续叠加，不会改集合本身）
          </span>
        </div>
      )}

      <FilterChips
        filter={urlState.filter}
        onChange={updateFilter}
        onClearAll={() => {
          anchorRef.current = null;
          setSelectedIds(new Set());
          setUrlState((previous) => ({ ...previous, filter: EMPTY_FILTER }));
        }}
      />

      <div className="min-h-0 flex-1">
        {urlState.view === "list" ? (
          <AssetList
            assets={assets}
            total={total}
            isLoading={query.isLoading}
            isFetchingNextPage={query.isFetchingNextPage}
            hasNextPage={Boolean(query.hasNextPage)}
            onLoadMore={() => void query.fetchNextPage()}
            onRetry={() => void query.refetch()}
            error={query.error ? describeError(query.error) : null}
            baseUrl={baseUrl}
            selectedIds={selectedIds}
            onSelect={handleSelect}
            onToggle={handleToggle}
            emptyAction={<p className="text-xs text-muted-foreground">用右上角“添加文件夹”开始扫描</p>}
            filtered={filtered}
            onClearFilter={() => setUrlState((previous) => ({ ...previous, filter: EMPTY_FILTER }))}
          />
        ) : (
          <AssetGrid
            assets={assets}
            total={total}
            isLoading={query.isLoading}
            isFetchingNextPage={query.isFetchingNextPage}
            hasNextPage={Boolean(query.hasNextPage)}
            onLoadMore={() => void query.fetchNextPage()}
            onRetry={() => void query.refetch()}
            error={query.error ? describeError(query.error) : null}
            baseUrl={baseUrl}
            selectedIds={selectedIds}
            onSelect={handleSelect}
            emptyAction={<p className="text-xs text-muted-foreground">用右上角“添加文件夹”开始扫描</p>}
            filtered={filtered}
            onClearFilter={() => setUrlState((previous) => ({ ...previous, filter: EMPTY_FILTER }))}
          />
        )}
      </div>

      {selectedIds.size > 0 && (
        <SelectionBar
          selectedIds={[...selectedIds]}
          tags={tags}
          onClear={clearSelection}
          onDone={clearSelection}
        />
      )}

      <AssetDetailDrawer
        assetId={detailId}
        orderedIds={orderedIds}
        onNavigate={setDetailId}
        onClose={() => setDetailId(null)}
        baseUrl={baseUrl}
        tags={tags}
      />

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>把当前条件存为集合</DialogTitle>
            <DialogDescription>
              集合保存的是筛选条件，之后点它就能随时回到这批素材。
            </DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            value={saveName}
            placeholder="集合名称"
            aria-label="集合名称"
            onChange={(event) => setSaveName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && saveName.trim() && !saveCollection.isPending) {
                saveCollection.mutate(saveName.trim());
              }
            }}
            className="h-8 w-full border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          {saveError && <p className="text-[11px] text-destructive">{saveError}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setSaveOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!saveName.trim() || saveCollection.isPending}
              onClick={() => saveCollection.mutate(saveName.trim())}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={selectAllOpen} onOpenChange={setSelectAllOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>选择全部结果？</DialogTitle>
            <DialogDescription>
              将选择当前条件下的 {total} 项（跨页）；批量操作会按 500 条分批执行。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setSelectAllOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={selectAllResults.isPending}
              onClick={() => selectAllResults.mutate()}
            >
              选择全部
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
