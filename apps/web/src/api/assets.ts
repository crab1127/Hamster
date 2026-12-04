//! 领域接口封装：路径与 `crates/api-contract/src/paths.rs` 一一对应。
//! 组件只调用这里的函数，不自己拼 URL（缩略图除外，见 `thumbnailUrl`）。

import { apiFetch, type QueryValue } from "./client";
import type {
  AssetDTO,
  AssetListQuery,
  AssetListResponse,
  AttachTagsRequest,
  BatchRequest,
  BatchResponse,
  CollectionDTO,
  CreateCollectionRequest,
  CreateTagRequest,
  CreateWatchRootRequest,
  DuplicateListResponse,
  HealthResponse,
  ScanRequest,
  ScanResponse,
  ScanStatusResponse,
  SearchIdsResponse,
  SearchRequest,
  TagDTO,
  ThumbnailSize,
  UpdateAssetRequest,
  UpdateCollectionRequest,
  UpdateTagRequest,
  WatchRootDTO,
} from "./types";

const PREFIX = "/api";

const PATHS = {
  health: `${PREFIX}/health`,
  events: `${PREFIX}/events`,
  assets: `${PREFIX}/assets`,
  batch: `${PREFIX}/assets/batch`,
  duplicates: `${PREFIX}/assets/duplicates`,
  asset: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}`,
  thumbnail: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/thumbnail`,
  assetTags: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/tags`,
  assetTag: (id: string, tagId: string) =>
    `${PREFIX}/assets/${encodeURIComponent(id)}/tags/${encodeURIComponent(tagId)}`,
  tags: `${PREFIX}/tags`,
  tag: (id: string) => `${PREFIX}/tags/${encodeURIComponent(id)}`,
  collections: `${PREFIX}/collections`,
  collection: (id: string) => `${PREFIX}/collections/${encodeURIComponent(id)}`,
  collectionAssets: (id: string) => `${PREFIX}/collections/${encodeURIComponent(id)}/assets`,
  search: `${PREFIX}/search`,
  searchIds: `${PREFIX}/search/ids`,
  watchRoots: `${PREFIX}/watch-roots`,
  watchRoot: (id: string) => `${PREFIX}/watch-roots/${encodeURIComponent(id)}`,
  scan: `${PREFIX}/assets/scan`,
  scanStatus: (scanId: string) =>
    `${PREFIX}/assets/scan/${encodeURIComponent(scanId)}/status`,
  scanCancel: (scanId: string) => `${PREFIX}/assets/scan/${encodeURIComponent(scanId)}/cancel`,
} as const;

export interface AssetListParams extends AssetListQuery {
  page?: number;
  page_size?: number;
}

/** 列表分页参数转 query：undefined 会被 apiFetch 跳过。 */
function listQuery(params: AssetListParams): Record<string, QueryValue> {
  return {
    page: params.page,
    page_size: params.page_size,
    sort: params.sort,
    order: params.order,
    project_id: params.project_id,
  };
}

export const assetsApi = {
  /** 发起扫描，服务端立即返回 202 与 scan_id。 */
  scan: (paths: string[], projectId?: string) =>
    apiFetch<ScanResponse>(PATHS.scan, {
      method: "POST",
      body: { paths, project_id: projectId } satisfies ScanRequest,
    }),

  scanStatus: (scanId: string) => apiFetch<ScanStatusResponse>(PATHS.scanStatus(scanId)),

  cancelScan: (scanId: string) => apiFetch<void>(PATHS.scanCancel(scanId), { method: "POST" }),

  list: (params: AssetListParams = {}, signal?: AbortSignal) =>
    apiFetch<AssetListResponse>(PATHS.assets, { query: listQuery(params), signal }),

  get: (id: string) => apiFetch<AssetDTO>(PATHS.asset(id)),

  update: (id: string, patch: UpdateAssetRequest) =>
    apiFetch<AssetDTO>(PATHS.asset(id), { method: "PATCH", body: patch }),

  /** 默认只从库移除；`deleteFile` 为 true 时同时删磁盘文件。 */
  remove: (id: string, deleteFile = false) =>
    apiFetch<void>(PATHS.asset(id), {
      method: "DELETE",
      query: { delete_file: deleteFile },
    }),

  batch: (request: BatchRequest) =>
    apiFetch<BatchResponse>(PATHS.batch, { method: "POST", body: request }),

  duplicates: (page = 1, pageSize = 50) =>
    apiFetch<DuplicateListResponse>(PATHS.duplicates, {
      query: { page, page_size: pageSize },
    }),

  /** `<img src>` 用；baseUrl 由 `useApiBaseUrl()` 提供。 */
  thumbnailUrl: (baseUrl: string, id: string, size: ThumbnailSize = "medium") =>
    `${baseUrl}${PATHS.thumbnail(id)}?size=${size}`,
};

export const tagsApi = {
  list: () => apiFetch<TagDTO[]>(PATHS.tags),

  create: (request: CreateTagRequest) =>
    apiFetch<TagDTO>(PATHS.tags, { method: "POST", body: request }),

  update: (id: string, patch: UpdateTagRequest) =>
    apiFetch<TagDTO>(PATHS.tag(id), { method: "PATCH", body: patch }),

  remove: (id: string) => apiFetch<void>(PATHS.tag(id), { method: "DELETE" }),

  attach: (assetId: string, tagIds: string[]) =>
    apiFetch<void>(PATHS.assetTags(assetId), {
      method: "POST",
      body: { tag_ids: tagIds } satisfies AttachTagsRequest,
    }),

  detach: (assetId: string, tagId: string) =>
    apiFetch<void>(PATHS.assetTag(assetId, tagId), { method: "DELETE" }),
};

export const collectionsApi = {
  list: () => apiFetch<CollectionDTO[]>(PATHS.collections),

  create: (request: CreateCollectionRequest) =>
    apiFetch<CollectionDTO>(PATHS.collections, { method: "POST", body: request }),

  update: (id: string, patch: UpdateCollectionRequest) =>
    apiFetch<CollectionDTO>(PATHS.collection(id), { method: "PATCH", body: patch }),

  remove: (id: string) => apiFetch<void>(PATHS.collection(id), { method: "DELETE" }),

  assets: (id: string, params: { page?: number; page_size?: number } = {}) =>
    apiFetch<AssetListResponse>(PATHS.collectionAssets(id), {
      query: { page: params.page, page_size: params.page_size },
    }),
};

export const searchApi = {
  /** 有 query / 筛选条件时走这个接口，不要和 `assetsApi.list` 混用。 */
  search: (request: SearchRequest) =>
    apiFetch<AssetListResponse>(PATHS.search, { method: "POST", body: request }),

  /** 按筛选全选：只取命中的 id，不拉完整 DTO。 */
  ids: (request: SearchRequest) =>
    apiFetch<SearchIdsResponse>(PATHS.searchIds, { method: "POST", body: request }),
};

export const watchRootsApi = {
  list: () => apiFetch<WatchRootDTO[]>(PATHS.watchRoots),

  create: (req: CreateWatchRootRequest) =>
    apiFetch<WatchRootDTO>(PATHS.watchRoots, { method: "POST", body: req }),

  remove: (id: string) => apiFetch<void>(PATHS.watchRoot(id), { method: "DELETE" }),
};

export const systemApi = {
  health: () => apiFetch<HealthResponse>(PATHS.health),
  eventsUrl: (baseUrl: string) => `${baseUrl}${PATHS.events}`,
};
