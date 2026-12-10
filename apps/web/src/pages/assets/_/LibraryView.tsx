import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookmarkPlus, LayoutGrid, List, PanelRightClose, PanelRightOpen } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { Button } from "@hdm/ui/components/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useDefaultLayout,
} from "@hdm/ui/components/resizable";
import { collectionsApi, searchApi } from "@/api/assets";
import { ApiError } from "@/api/client";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import type { AssetDTO, SearchRequest } from "@/api/types";
import { AddAssetsButton } from "@/pages/assets/_/AddAssetsButton";
import { AssetDetailDrawer } from "@/pages/assets/_/AssetDetailDrawer";
import type { SeekRequest } from "@/pages/assets/_/AssetPlayer";
import { SubtitleHits } from "@/pages/assets/_/SubtitleHits";
import { AssetGrid } from "@/pages/assets/_/AssetGrid";
import { AssetList } from "@/pages/assets/_/AssetList";
import { SelectionBar } from "@/pages/assets/_/SelectionBar";
import {
  queryKeys,
  useCollections,
  useLibraryAssets,
  useTags,
  useVirtualFolderTree,
  useWatchRoots,
  type LibrarySource,
} from "@/pages/assets/_/hooks";
import { CollectionRuleBar } from "@/pages/assets/_/CollectionRuleBar";
import { joinFolderPrefix } from "@/pages/assets/_/folderPath";
import {
  collectionPath,
  folderDisplayName,
  folderPath,
  virtualFolderPath,
} from "@/pages/assets/_paths";
import { virtualFolderBreadcrumb } from "@/pages/assets/_/virtualFolderTree";
import { FilterChips } from "@/pages/assets/_/search/FilterChips";
import { FilterPanel } from "@/pages/assets/_/search/FilterPanel";
import { SearchBar } from "@/pages/assets/_/search/SearchBar";
import {
  DEFAULT_SEMANTIC_ENGINE,
  DEFAULT_SORT,
  EMPTY_FILTER,
  SEMANTIC_ENGINES,
  SORT_OPTIONS,
  buildSearchRequest,
  conditionToFilter,
  filterToCondition,
  isFilterEmpty,
  mergeFilter,
  readUrlState,
  urlStateToParams,
  type LibraryFilter,
} from "@/pages/assets/_/search/filters";
import { describeError } from "@/lib/errors";
import { toast } from "@hdm/ui/components/toast";

export type LibraryScope =
  | "all"
  | "unused"
  | "used"
  | "collection"
  | "folder"
  | "virtualFolder";

interface LibraryViewProps {
  scope: LibraryScope;
}

/**
 * 素材库内容区：工具条 + 条件条 + 虚拟网格 + 选择条 + 详情抽屉。
 *
 * 视图（全部/集合/文件夹）由**路由**决定，筛选条件由 URL 决定：
 * 集合条件来自集合定义，URL 里的条件是在其之上的附加条件；
 * 物理文件夹 path_prefix 由路由 id + `sub` 决定；虚拟夹用 virtual_folder_id。
 */
export function LibraryView({ scope }: LibraryViewProps) {
  const baseUrl = useApiBaseUrl();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id?: string }>();
  const queryClient = useQueryClient();

  const collectionId = scope === "collection" ? params.id : undefined;
  const folderId = scope === "folder" ? params.id : undefined;
  const virtualFolderId = scope === "virtualFolder" ? params.id : undefined;
  const collectionsQuery = useCollections();
  const watchRootsQuery = useWatchRoots();
  const virtualTreeQuery = useVirtualFolderTree();
  const tagsQuery = useTags();
  const collections = useMemo(() => collectionsQuery.data ?? [], [collectionsQuery.data]);
  const watchRoots = useMemo(() => watchRootsQuery.data ?? [], [watchRootsQuery.data]);
  const virtualTree = useMemo(() => virtualTreeQuery.data ?? [], [virtualTreeQuery.data]);
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);
  const collection = useMemo(
    () => (collectionId ? collections.find((item) => item.id === collectionId) : undefined),
    [collectionId, collections],
  );
  const folderRoot = useMemo(
    () => (folderId ? watchRoots.find((item) => item.id === folderId) : undefined),
    [folderId, watchRoots],
  );
  const virtualTrail = useMemo(
    () => (virtualFolderId ? virtualFolderBreadcrumb(virtualTree, virtualFolderId) : []),
    [virtualFolderId, virtualTree],
  );
  const virtualFolder = virtualTrail[virtualTrail.length - 1];
  const folderSub = useMemo(() => {
    const value = new URLSearchParams(location.search).get("sub");
    return value?.trim() || "";
  }, [location.search]);
  const folderPathPrefix = useMemo(() => {
    if (!folderRoot) {
      return undefined;
    }
    return joinFolderPrefix(folderRoot.path, folderSub || undefined);
  }, [folderRoot, folderSub]);
  const includeSubfolders = useMemo(() => {
    const raw = new URLSearchParams(location.search).get("deep");
    return raw !== "0";
  }, [location.search]);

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
    const paramsOut = urlStateToParams(urlState);
    // 文件夹导航的 sub / deep 与筛选参数共存，写回时不能丢掉。
    if (scope === "folder") {
      if (folderSub) {
        paramsOut.set("sub", folderSub);
      }
      if (!includeSubfolders) {
        paramsOut.set("deep", "0");
      }
    }
    const next = `?${paramsOut.toString()}`.replace(/\?$/, "");
    if (next === searchRef.current) {
      return;
    }
    searchRef.current = next;
    void navigate(`${location.pathname}${next}`, { replace: true });
  }, [folderSub, includeSubfolders, location.pathname, navigate, scope, urlState]);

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
    const collectionPathPrefix = collection?.filter.path_prefix;
    const pathPrefix = folderPathPrefix ?? collectionPathPrefix;
    const needsSearch =
      scope === "folder" ||
      scope === "virtualFolder" ||
      forcedStatus !== undefined ||
      !isFilterEmpty(effectiveFilter) ||
      !defaultSort ||
      Boolean(pathPrefix);

    if (!needsSearch) {
      return { kind: "all" };
    }
    const request = buildSearchRequest(effectiveFilter, urlState.sort, urlState.order);
    if (forcedStatus !== undefined) {
      request.usage_status = forcedStatus;
    }
    if (pathPrefix) {
      request.path_prefix = pathPrefix;
      request.include_subfolders =
        scope === "folder" ? includeSubfolders : (collection?.filter.include_subfolders ?? true);
    }
    if (scope === "virtualFolder" && virtualFolderId) {
      request.virtual_folder_id = virtualFolderId;
    }
    return { kind: "search", request };
  }, [
    collection?.filter.include_subfolders,
    collection?.filter.path_prefix,
    defaultSort,
    effectiveFilter,
    folderPathPrefix,
    forcedStatus,
    includeSubfolders,
    scope,
    urlState.order,
    urlState.sort,
    virtualFolderId,
  ]);

  const query = useLibraryAssets(source);
  const assets: AssetDTO[] = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  const total = query.data?.pages[0]?.total ?? 0;
  const orderedIds = useMemo(() => assets.map((asset) => asset.id), [assets]);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [detailId, setDetailId] = useState<string | null>(null);
  /** 右侧详情栏（第三栏）是否展开；折叠后网格自动占满。窄窗口默认收起，避免把网格挤成一条。 */
  const [inspectorOpen, setInspectorOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 1180,
  );
  // 字幕命中带过来的时间点：token 保证「重复点同一条」也能再跳一次
  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [selectAllOpen, setSelectAllOpen] = useState(false);

  // 窗口缩到 1180 以下时自动收起详情栏；放大回来不强行弹出，尊重用户当前选择。
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1179px)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setInspectorOpen(false);
      }
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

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
    setInspectorOpen(true);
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
    mutationFn: (name: string) => {
      const filter = filterToCondition(effectiveFilter);
      if (folderPathPrefix) {
        filter.path_prefix = folderPathPrefix;
        filter.include_subfolders = includeSubfolders;
      }
      return collectionsApi.create({ name, filter });
    },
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
    (scope === "virtualFolder"
      ? (virtualFolder?.name ?? "虚拟文件夹")
      : scope === "folder"
        ? folderRoot
          ? folderSub
            ? folderSub.split(/[\\/]/).filter(Boolean).slice(-1)[0]
            : folderDisplayName(folderRoot.path)
          : "文件夹"
        : scope === "unused"
          ? "未使用"
          : scope === "used"
            ? "已使用"
            : "全部素材");
  const filtered =
    !isFilterEmpty(effectiveFilter) ||
    forcedStatus !== undefined ||
    Boolean(collection) ||
    scope === "folder" ||
    scope === "virtualFolder";
  /** 语义检索固定按相似度排序，服务端不看 sort/order，所以不给可切换的排序下拉。 */
  const semanticRanked =
    source.kind === "search" && Boolean(source.request.semantic_query);
  const sortValue = `${urlState.sort}:${urlState.order}`;
  const knownSort = SORT_OPTIONS.some((option) => option.value === sortValue);
  const allLoadedSelected = assets.length > 0 && selectedIds.size === assets.length;

  const semantic = urlState.filter.semantic;
  const engine = urlState.filter.engine;
  const textEngine = semantic && engine === "text";
  /** 引擎选中的模型没就绪时服务端返 503 MODEL_NOT_READY，要直接说清该装哪个 / 怎么绕。 */
  const modelNotReady =
    semantic && query.error instanceof ApiError && query.error.code === "MODEL_NOT_READY";
  const queryError = query.error ? describeError(query.error) : null;
  const errorText =
    queryError && modelNotReady
      ? engine === "text"
        ? `${queryError}。到「设置 → 模型」安装并启用 bge-small-zh-v1.5，或切到「视觉」引擎。`
        : `${queryError}。到「设置 → 模型」安装并启用 Chinese-CLIP，或切到「描述」引擎。`
      : queryError;
  const emptyText = textEngine
    ? "描述文本语义只搜「描述」字段：没有命中说明素材没写描述，或描述里没有相近的说法"
    : "没有符合条件的素材";

  // 详情栏开关会改 panel 集合；用 panelIds 分别记住「展开 / 收起」两套比例。
  const libraryPanelIds = inspectorOpen
    ? ["assets-library-main", "assets-library-detail"]
    : ["assets-library-main"];
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "hdm-assets-library",
    panelIds: libraryPanelIds,
    onlySaveAfterUserInteractions: true,
  });

  return (
    <ResizablePanelGroup
      key={libraryPanelIds.join(":")}
      orientation="horizontal"
      className="min-h-0 flex-1 overflow-hidden"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
    >
      <ResizablePanel id="assets-library-main" minSize={360} className="min-h-0">
      <main className="relative flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 flex-col gap-2.5 bg-background/85 px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-[180px] flex-1">
            <h1 className="truncate text-[15px] font-semibold tracking-tight">{title}</h1>
            {scope === "folder" && folderRoot && (
              <nav className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                <button
                  type="button"
                  className="hover:text-foreground hover:underline"
                  onClick={() => navigate(folderPath(folderRoot.id))}
                >
                  {folderDisplayName(folderRoot.path)}
                </button>
                {folderSub
                  .split(/[\\/]/)
                  .filter(Boolean)
                  .map((segment, index, parts) => {
                    const rel = parts.slice(0, index + 1).join("/");
                    const last = index === parts.length - 1;
                    return (
                      <span key={rel} className="flex items-center gap-1">
                        <span aria-hidden>/</span>
                        {last ? (
                          <span className="text-foreground">{segment}</span>
                        ) : (
                          <button
                            type="button"
                            className="hover:text-foreground hover:underline"
                            onClick={() => navigate(folderPath(folderRoot.id, rel))}
                          >
                            {segment}
                          </button>
                        )}
                      </span>
                    );
                  })}
                <label className="ml-2 flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={includeSubfolders}
                    onChange={(event) => {
                      const params = new URLSearchParams(location.search);
                      if (event.target.checked) {
                        params.delete("deep");
                      } else {
                        params.set("deep", "0");
                      }
                      const next = `?${params.toString()}`.replace(/\?$/, "");
                      searchRef.current = next;
                      void navigate(`${location.pathname}${next}`, { replace: true });
                    }}
                    className="size-3"
                  />
                  含子文件夹
                </label>
              </nav>
            )}
            {scope === "virtualFolder" && virtualTrail.length > 0 && (
              <nav className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                {virtualTrail.map((node, index) => {
                  const last = index === virtualTrail.length - 1;
                  return (
                    <span key={node.id} className="flex items-center gap-1">
                      {index > 0 && <span aria-hidden>/</span>}
                      {last ? (
                        <span className="text-foreground">{node.name}</span>
                      ) : (
                        <button
                          type="button"
                          className="hover:text-foreground hover:underline"
                          onClick={() => navigate(virtualFolderPath(node.id))}
                        >
                          {node.name}
                        </button>
                      )}
                    </span>
                  );
                })}
                <span className="ml-2 text-muted-foreground">仅直接成员 · 不改磁盘路径</span>
              </nav>
            )}
            <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
              {scope === "folder" && !folderRoot && !watchRootsQuery.isLoading
                ? "找不到该文件夹（可能已停止监控）"
                : scope === "virtualFolder" &&
                    !virtualFolder &&
                    !virtualTreeQuery.isLoading
                  ? "找不到该虚拟文件夹"
                  : query.isLoading
                    ? "加载中…"
                    : query.error
                      ? "查询失败"
                      : total > 0
                        ? `共 ${total} 个素材`
                        : filtered
                          ? emptyText
                          : "没有素材"}
            </p>
          </div>
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/60 p-0.5" role="group" aria-label="视图模式">
              <button
                type="button"
                aria-label="网格视图"
                aria-pressed={urlState.view === "grid"}
                title="网格视图"
                onClick={() => setUrlState((previous) => ({ ...previous, view: "grid" }))}
                className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                  urlState.view === "grid"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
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
                className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                  urlState.view === "list"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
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
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={inspectorOpen ? "收起详情栏" : "展开详情栏"}
              aria-pressed={inspectorOpen}
              title={inspectorOpen ? "收起详情栏" : "展开详情栏"}
              onClick={() => setInspectorOpen((value) => !value)}
            >
              {inspectorOpen ? (
                <PanelRightClose className="size-4" aria-hidden />
              ) : (
                <PanelRightOpen className="size-4" aria-hidden />
              )}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SearchBar
            value={urlState.filter.query}
            onChange={(value) => updateFilter({ query: value, similarTo: "" })}
            placeholder={
              !semantic
                ? "搜索文件名 / 描述 / 标签"
                : engine === "text"
                  ? "描述语义：搜素材描述里的说法，如「年轻女性」"
                  : "语义搜索：描述画面内容，回车搜索"
            }
            className="w-full max-w-[260px]"
          />
          <Button
            type="button"
            variant={semantic ? "default" : "outline"}
            size="sm"
            className="shrink-0"
            aria-pressed={semantic}
            title="开启后用自然语言搜：视觉=CLIP 看画面，描述=文本向量读 description"
            onClick={() =>
              updateFilter({
                semantic: !semantic,
                // 关掉语义时顺手把引擎归位：URL 只有在语义开启时才写 engine，
                // 否则会出现“界面上是描述、链接里没有”的错位，刷新后行为又变了。
                engine: DEFAULT_SEMANTIC_ENGINE,
                similarTo: "",
              })
            }
          >
            语义
          </Button>
          {semantic && (
            <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border/70 bg-muted/60 p-0.5" role="group" aria-label="语义引擎">
              {SEMANTIC_ENGINES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={engine === option.value}
                  title={option.hint}
                  onClick={() => updateFilter({ engine: option.value })}
                  className={`flex h-7 items-center rounded-md px-2 text-xs transition-colors ${
                    engine === option.value
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <FilterPanel
            filter={urlState.filter}
            onChange={updateFilter}
            onReset={resetFilter}
            tags={tags}
            tagsLoading={tagsQuery.isLoading}
          />
          {semanticRanked ? (
            <span
              title="语义检索按相似度排序，排序方式对结果无效"
              className="flex h-9 shrink-0 items-center rounded-lg border border-border/70 bg-muted/60 px-2.5 text-xs text-muted-foreground"
            >
              按相似度
            </span>
          ) : (
            <select
              value={sortValue}
              aria-label="排序方式"
              onChange={(event) => changeSort(event.target.value)}
              className="h-9 shrink-0 rounded-lg border border-input bg-card px-2.5 text-xs shadow-sm outline-none transition-colors hover:border-muted-foreground/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            >
              {!knownSort && <option value={sortValue}>自定义排序</option>}
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}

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

      {/*
        保留上一屏（keepPreviousData）时列表非空，AssetGrid 的错误空态不会出现，
        错误就被“上一批结果”盖住了 —— 换引擎最容易踩这个，所以这里补一条横幅。
        列表为空时由 AssetGrid/AssetList 的空态负责，不重复显示。
      */}
      {queryError && assets.length > 0 && (
        <div className="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-[11px] text-destructive">
          <span className="min-w-0 flex-1">{errorText}</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-[11px]"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </div>
      )}

      <SubtitleHits
        query={urlState.filter.query}
        onPick={(assetId, startMs) => {
          setDetailId(assetId);
          setSeekRequest({ assetId, ms: startMs, token: Date.now() });
        }}
      />

      {collection && (
        <CollectionRuleBar
          collection={collection}
          tags={tags}
          tagsLoading={tagsQuery.isLoading}
        />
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
            error={errorText}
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
            error={errorText}
            baseUrl={baseUrl}
            selectedIds={selectedIds}
            activeId={detailId}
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
          virtualFolders={virtualTree}
          currentVirtualFolderId={virtualFolderId}
          onClear={clearSelection}
          onDone={clearSelection}
        />
      )}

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
      </ResizablePanel>

      {inspectorOpen && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel
            id="assets-library-detail"
            defaultSize={360}
            minSize={280}
            maxSize={520}
            groupResizeBehavior="preserve-pixel-size"
            className="min-h-0"
          >
            <AssetDetailDrawer
              assetId={detailId}
              orderedIds={orderedIds}
              onNavigate={setDetailId}
              onClose={() => setDetailId(null)}
              baseUrl={baseUrl}
              tags={tags}
              seek={seekRequest}
              onFindSimilar={(id) => {
                setDetailId(null);
                updateFilter({ similarTo: id, query: "", semantic: false });
              }}
            />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}
