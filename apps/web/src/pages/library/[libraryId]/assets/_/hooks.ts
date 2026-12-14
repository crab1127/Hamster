import { ApiError } from "@/api/client";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  assetsApi,
  boardsApi,
  searchApi,
  tagsApi,
  trashApi,
  virtualFoldersApi,
  watchRootsApi,
} from "@/api/assets";
import type {
  AssetListResponse,
  AssetDTO,
  BoardDTO,
  DuplicateListResponse,
  SearchRequest,
  TagDTO,
  VirtualFolderNodeDTO,
  WatchRootDTO,
  WatchSubfolderDTO,
} from "@/api/types";

/** 一页 100 条：契合虚拟滚动，也让 `page_size` 远低于服务端上限 200。 */
export const ASSETS_PAGE_SIZE = 100;

/**
 * 数据源：无筛选走 `GET /api/assets`（便宜、可分页），
 * 有筛选/搜索/排序走 `POST /api/search`。两者返回同一个分页结构，上层不区分。
 */
export type LibrarySource = { kind: "all" } | { kind: "search"; request: SearchRequest };

export const queryKeys = {
  /**
   * 统一挂在 `["assets"]` 下：`useScan` 里 `invalidateQueries({ queryKey: ["assets"] })`
   * 靠前缀匹配就能同时命中列表与详情页。
   */
  library: (source: LibrarySource) => ["assets", "library", source] as const,
  asset: (id: string) => ["assets", "detail", id] as const,
  tags: () => ["tags"] as const,
  boards: () => ["boards"] as const,
  boardDetail: (id: string) => ["boards", "detail", id] as const,
  duplicates: (page: number, pageSize: number) => ["assets", "duplicates", page, pageSize] as const,
  trash: (page: number, pageSize: number) => ["assets", "trash", page, pageSize] as const,
  watchRoots: () => ["watch-roots"] as const,
  virtualFolders: () => ["virtual-folders"] as const,
};

/** 无限列表：`getNextPageParam` 用服务端返回的 total 判断还有没有下一页。 */
export function useLibraryAssets(source: LibrarySource) {
  return useInfiniteQuery<AssetListResponse>({
    queryKey: queryKeys.library(source),
    queryFn: ({ pageParam, signal }) => {
      const page = pageParam as number;
      if (source.kind === "search") {
        return searchApi.search({ ...source.request, page, page_size: ASSETS_PAGE_SIZE });
      }
      return assetsApi.list({ page, page_size: ASSETS_PAGE_SIZE }, signal);
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const loaded = lastPage.page * lastPage.page_size;
      return loaded < lastPage.total ? lastPage.page + 1 : undefined;
    },
    // 换筛选条件时保留上一屏，避免整页闪骨架。
    placeholderData: keepPreviousData,
    // 服务端已经应答（4xx/5xx，含 MODEL_NOT_READY）时重试没有意义，只会让用户干等；
    // 只有网络层异常（没有 ApiError，比如断连）才退避重试两次。
    retry: (failureCount, error) =>
      failureCount < 2 && !(error instanceof ApiError),
    staleTime: 30_000,
  });
}

export function useAsset(id: string | null) {
  return useQuery<AssetDTO>({
    queryKey: queryKeys.asset(id ?? ""),
    queryFn: () => assetsApi.get(id as string),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

export function useTags() {
  return useQuery<TagDTO[]>({
    queryKey: queryKeys.tags(),
    queryFn: tagsApi.list,
    staleTime: 60_000,
  });
}

export function useBoards() {
  return useQuery<BoardDTO[]>({
    queryKey: queryKeys.boards(),
    queryFn: boardsApi.list,
    staleTime: 30_000,
  });
}

/** 重复检测按页取，不做无限滚动（后端每组最多 10 条）。 */
export function useDuplicateGroups(page: number, pageSize = 50) {
  return useQuery<DuplicateListResponse>({
    queryKey: queryKeys.duplicates(page, pageSize),
    queryFn: () => assetsApi.duplicates(page, pageSize),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function useWatchRoots() {
  return useQuery<WatchRootDTO[]>({
    queryKey: queryKeys.watchRoots(),
    queryFn: watchRootsApi.list,
    staleTime: 30_000,
  });
}

/**
 * 监控根下某一层的已入库子目录（文件夹页上方的文件夹卡片区用）。
 * 与侧栏 FolderTree 共用同一个 queryKey，展开树后进页面不重复请求。
 */
export function useWatchSubfolders(rootId: string | undefined, rel: string | undefined) {
  return useQuery<WatchSubfolderDTO[]>({
    queryKey: [...queryKeys.watchRoots(), "sub", rootId ?? "", rel ?? ""],
    queryFn: () => watchRootsApi.subfolders(rootId as string, rel || undefined),
    enabled: Boolean(rootId),
    staleTime: 30_000,
  });
}

export function useVirtualFolderTree() {
  return useQuery<VirtualFolderNodeDTO[]>({
    queryKey: queryKeys.virtualFolders(),
    queryFn: virtualFoldersApi.tree,
    staleTime: 30_000,
  });
}

export function useTrash(page: number, pageSize = 50) {
  return useQuery<AssetListResponse>({
    queryKey: queryKeys.trash(page, pageSize),
    queryFn: () => trashApi.list(page, pageSize),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}
