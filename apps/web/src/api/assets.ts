//! 领域接口封装：路径与 `crates/api-contract/src/paths.rs` 一一对应。
//! 组件只调用这里的函数，不自己拼 URL（缩略图除外，见 `thumbnailUrl`）。

import { apiFetch, apiFetchRaw, type QueryValue } from "./client";
import type {
  AppSettingsDTO,
  UpdateSettingsRequest,
  AssetDTO,
  AssetListQuery,
  AssetListResponse,
  AttachTagsRequest,
  BatchRequest,
  BatchResponse,
  ExportAssetsRequest,
  ExportAssetsResponse,
  ExportLibraryRequest,
  ExportLibraryResponse,
  LibraryMetadata,
  BoardDTO,
  BoardDetailDTO,
  BoardEdgeDTO,
  BoardNodeDTO,
  CreateBoardEdgeRequest,
  CreateBoardNodeRequest,
  CreateBoardRequest,
  ImportBoardNodesRequest,
  UpdateBoardNodeRequest,
  UpdateBoardRequest,
  ClearTagAssociationsResponse,
  CreateTagRequest,
  CreateWatchRootRequest,
  MergeTagsRequest,
  MergeTagsResponse,
  DuplicateListResponse,
  HealthResponse,
  LibraryDTO,
  LibraryListResponse,
  CreateLibraryRequest,
  CreateLibraryResponse,
  UpdateLibraryRequest,
  ScanFilterResponse,
  ScanMode,
  ScanRequest,
  ScanResponse,
  ScanStatusResponse,
  SearchIdsResponse,
  SearchRequest,
  TagDTO,
  ThumbnailSize,
  UpdateAssetRequest,
  UpdateScanFilterRequest,
  UpdateTagRequest,
  MoveVirtualFolderRequest,
  UpdateVirtualFolderRequest,
  VirtualFolderDTO,
  VirtualFolderMembersRequest,
  VirtualFolderMembersResponse,
  VirtualFolderNodeDTO,
  WatchRootDTO,
  WatchSubfolderDTO,
  CreateVirtualFolderRequest,
  ModelPreferencesDTO,
  ModelStatusDTO,
  UpdateModelPreferencesRequest,
  CollectSearchResponseDTO,
  CollectStatusDTO,
  CreateDirectDownloadsRequest,
  CreateDirectDownloadsResponse,
  CreateDownloadRequest,
  DownloadTaskDTO,
  ProbeRequest,
  ProbeResultDTO,
  ResolveDownloadRequest,
  ResolveDownloadResponse,
  InstallToolRequest,
  ToolPreferencesDTO,
  ToolReleaseDTO,
  ToolStatusDTO,
  UpdateToolPreferencesRequest,
  FetchSubtitleResponse,
  SubtitleSearchRequest,
  SubtitleSearchResponse,
  SubtitleSegmentsDTO,
  SubtitleTrackDTO,
  TranscribeStartResponse,
  TranscribeStatusDTO,
  CreateLinkRequest,
  CreateTextRequest,
  CreateWebAssetResponse,
  CreateClipRequest,
  ClipCreateResponse,
  ScreenshotCreateResponse,
  ScreenshotQuery,
  TaskSource,
  TaskSummaryDTO,
  NotificationListDTO,
} from "./types";

const PREFIX = "/api";

const PATHS = {
  health: `${PREFIX}/health`,
  // 应用偏好（跨库全局 KV）：不属于任何库。
  settings: `${PREFIX}/settings`,
  events: `${PREFIX}/events`,
  // 任务中心：下载 / 模型 / 工具。
  tasks: `${PREFIX}/tasks`,
  taskCancel: (source: string, id: string) =>
    `${PREFIX}/tasks/${encodeURIComponent(source)}/${encodeURIComponent(id)}/cancel`,
  taskRetry: (source: string, id: string) =>
    `${PREFIX}/tasks/${encodeURIComponent(source)}/${encodeURIComponent(id)}/retry`,
  taskPause: (source: string, id: string) =>
    `${PREFIX}/tasks/${encodeURIComponent(source)}/${encodeURIComponent(id)}/pause`,
  taskResume: (source: string, id: string) =>
    `${PREFIX}/tasks/${encodeURIComponent(source)}/${encodeURIComponent(id)}/resume`,
  taskRemove: (source: string, id: string) =>
    `${PREFIX}/tasks/${encodeURIComponent(source)}/${encodeURIComponent(id)}`,
  notifications: `${PREFIX}/notifications`,
  notificationsReadAll: `${PREFIX}/notifications/read-all`,
  notificationRead: (id: string) =>
    `${PREFIX}/notifications/${encodeURIComponent(id)}/read`,
  notification: (id: string) => `${PREFIX}/notifications/${encodeURIComponent(id)}`,
  assets: `${PREFIX}/assets`,
  batch: `${PREFIX}/assets/batch`,
  exportAssets: `${PREFIX}/assets/export`,
  duplicates: `${PREFIX}/assets/duplicates`,
  assetLinks: `${PREFIX}/assets/links`,
  assetTexts: `${PREFIX}/assets/texts`,
  assetClips: `${PREFIX}/assets/clips`,
  assetScreenshots: `${PREFIX}/assets/screenshots`,
  asset: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}`,
  assetRestore: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/restore`,
  trash: `${PREFIX}/trash`,
  trashEmpty: `${PREFIX}/trash/empty`,
  trashItem: (id: string) => `${PREFIX}/trash/${encodeURIComponent(id)}`,
  thumbnail: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/thumbnail`,
  content: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/content`,
  assetSubtitles: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/subtitles`,
  assetSubtitle: (id: string, lang: string) =>
    `${PREFIX}/assets/${encodeURIComponent(id)}/subtitles/${encodeURIComponent(lang)}`,
  assetSubtitleFetch: (id: string) =>
    `${PREFIX}/assets/${encodeURIComponent(id)}/subtitles/fetch`,
  assetSubtitleTranscribe: (id: string) =>
    `${PREFIX}/assets/${encodeURIComponent(id)}/subtitles/transcribe`,
  subtitleSearch: `${PREFIX}/subtitles/search`,
  assetTags: (id: string) => `${PREFIX}/assets/${encodeURIComponent(id)}/tags`,
  assetTag: (id: string, tagId: string) =>
    `${PREFIX}/assets/${encodeURIComponent(id)}/tags/${encodeURIComponent(tagId)}`,
  tags: `${PREFIX}/tags`,
  tagsMerge: `${PREFIX}/tags/merge`,
  tag: (id: string) => `${PREFIX}/tags/${encodeURIComponent(id)}`,
  tagAssociations: (id: string) => `${PREFIX}/tags/${encodeURIComponent(id)}/associations`,
  // 画布：列表 / 详情 / 节点 / 连线。
  boards: `${PREFIX}/boards`,
  board: (id: string) => `${PREFIX}/boards/${encodeURIComponent(id)}`,
  boardNodes: (id: string) => `${PREFIX}/boards/${encodeURIComponent(id)}/nodes`,
  boardNodesImport: (id: string) =>
    `${PREFIX}/boards/${encodeURIComponent(id)}/nodes/import`,
  boardNode: (id: string, nodeId: string) =>
    `${PREFIX}/boards/${encodeURIComponent(id)}/nodes/${encodeURIComponent(nodeId)}`,
  boardEdges: (id: string) => `${PREFIX}/boards/${encodeURIComponent(id)}/edges`,
  boardEdge: (id: string, edgeId: string) =>
    `${PREFIX}/boards/${encodeURIComponent(id)}/edges/${encodeURIComponent(edgeId)}`,
  search: `${PREFIX}/search`,
  searchIds: `${PREFIX}/search/ids`,
  watchRoots: `${PREFIX}/watch-roots`,
  watchRoot: (id: string) => `${PREFIX}/watch-roots/${encodeURIComponent(id)}`,
  watchSubfolders: (id: string) =>
    `${PREFIX}/watch-roots/${encodeURIComponent(id)}/subfolders`,
  virtualFolders: `${PREFIX}/virtual-folders`,
  virtualFoldersTree: `${PREFIX}/virtual-folders/tree`,
  virtualFolder: (id: string) => `${PREFIX}/virtual-folders/${encodeURIComponent(id)}`,
  virtualFolderMove: (id: string) =>
    `${PREFIX}/virtual-folders/${encodeURIComponent(id)}/move`,
  virtualFolderMembers: (id: string) =>
    `${PREFIX}/virtual-folders/${encodeURIComponent(id)}/members`,
  models: `${PREFIX}/models`,
  modelsPreferences: `${PREFIX}/models/preferences`,
  model: (id: string) => `${PREFIX}/models/${encodeURIComponent(id)}`,
  modelInstall: (id: string) => `${PREFIX}/models/${encodeURIComponent(id)}/install`,
  modelCancel: (id: string) => `${PREFIX}/models/${encodeURIComponent(id)}/cancel`,
  modelStatus: (id: string) => `${PREFIX}/models/${encodeURIComponent(id)}/status`,
  tools: `${PREFIX}/tools`,
  toolsPreferences: `${PREFIX}/tools/preferences`,
  tool: (id: string) => `${PREFIX}/tools/${encodeURIComponent(id)}`,
  toolStatus: (id: string) => `${PREFIX}/tools/${encodeURIComponent(id)}/status`,
  toolLatest: (id: string) => `${PREFIX}/tools/${encodeURIComponent(id)}/latest`,
  toolInstall: (id: string) => `${PREFIX}/tools/${encodeURIComponent(id)}/install`,
  toolCancel: (id: string) => `${PREFIX}/tools/${encodeURIComponent(id)}/cancel`,
  collect: `${PREFIX}/collect`,
  collectSearch: `${PREFIX}/collect/search`,
  collectProbe: `${PREFIX}/collect/probe`,
  collectResolve: `${PREFIX}/collect/resolve`,
  collectTasks: `${PREFIX}/collect/tasks`,
  collectTask: (id: string) => `${PREFIX}/collect/tasks/${encodeURIComponent(id)}`,
  collectTaskPause: (id: string) =>
    `${PREFIX}/collect/tasks/${encodeURIComponent(id)}/pause`,
  collectTaskResume: (id: string) =>
    `${PREFIX}/collect/tasks/${encodeURIComponent(id)}/resume`,
  collectTaskCancel: (id: string) =>
    `${PREFIX}/collect/tasks/${encodeURIComponent(id)}/cancel`,
  downloads: `${PREFIX}/downloads`,
  scan: `${PREFIX}/assets/scan`,
  scanStatus: (scanId: string) =>
    `${PREFIX}/assets/scan/${encodeURIComponent(scanId)}/status`,
  scanCancel: (scanId: string) => `${PREFIX}/assets/scan/${encodeURIComponent(scanId)}/cancel`,
  // 导入过滤规则（迭代 34）：gitignore 语法，全局一套、相对每个扫描根生效。
  scanFilter: `${PREFIX}/scan-filter`,
  // ============ 物理多库 ============
  libraries: `${PREFIX}/libraries`,
  libraryById: (id: string) => `${PREFIX}/libraries/${encodeURIComponent(id)}`,
  /** 设为默认库：裸 `/api/...`（扩展截图 / 剪藏）与采集缺省落点。 */
  libraryDefault: (id: string) =>
    `${PREFIX}/libraries/${encodeURIComponent(id)}/default`,
  /** 备份 / 导出元数据：写文件，target_dir 由桌面对话框选出。 */
  libraryExport: (id: string) =>
    `${PREFIX}/libraries/${encodeURIComponent(id)}/export`,
  /** 元数据清单（只读）：备份对话框展示「将要备份什么」。 */
  libraryMetadata: (id: string) =>
    `${PREFIX}/libraries/${encodeURIComponent(id)}/metadata`,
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
  };
}

export const assetsApi = {
  /** 发起扫描，服务端立即返回 202 与 scan_id。 */
  scan: (paths: string[], mode: ScanMode = "index", mirrorFolders = false) =>
    apiFetch<ScanResponse>(PATHS.scan, {
      method: "POST",
      body: { paths, mode, mirror_folders: mirrorFolders } satisfies ScanRequest,
    }),

  scanStatus: (scanId: string) => apiFetch<ScanStatusResponse>(PATHS.scanStatus(scanId)),

  cancelScan: (scanId: string) => apiFetch<void>(PATHS.scanCancel(scanId), { method: "POST" }),

  /** 读导入过滤规则：`content` 为当前文本，`defaults` 是预置规则。 */
  scanFilter: () => apiFetch<ScanFilterResponse>(PATHS.scanFilter),

  /** 写导入过滤规则：语法错误的行只回报 warning，不阻断保存。 */
  updateScanFilter: (content: string) =>
    apiFetch<ScanFilterResponse>(PATHS.scanFilter, {
      method: "PUT",
      body: { content } satisfies UpdateScanFilterRequest,
    }),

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

  /** 从回收站还原。 */
  restore: (id: string) =>
    apiFetch<AssetDTO>(PATHS.assetRestore(id), { method: "POST" }),

  batch: (request: BatchRequest) =>
    apiFetch<BatchResponse>(PATHS.batch, { method: "POST", body: request }),

  /** 把选中素材导出到桌面端选定的目录（按虚拟夹分层）；浏览器端不可用。 */
  exportAssets: (request: ExportAssetsRequest) =>
    apiFetch<ExportAssetsResponse>(PATHS.exportAssets, { method: "POST", body: request }),

  duplicates: (page = 1, pageSize = 50) =>
    apiFetch<DuplicateListResponse>(PATHS.duplicates, {
      query: { page, page_size: pageSize },
    }),

  /** `<video src>` / `<img src>` 用；支持 Range，播放器 seek 依赖它。 */
  contentUrl: (baseUrl: string, id: string) =>
    `${baseUrl.replace(/\/$/, "")}${PATHS.content(id)}`,

  /** 该素材已有的字幕轨（按语言）。 */
  subtitles: (id: string) => apiFetch<SubtitleTrackDTO[]>(PATHS.assetSubtitles(id)),

  /** 某个语言的全部片段，播放器浮层用。 */
  subtitleSegments: (id: string, lang: string) =>
    apiFetch<SubtitleSegmentsDTO>(PATHS.assetSubtitle(id, lang)),

  /** 用 `source_url` 回原站补拉字幕（同步）。 */
  fetchSubtitles: (id: string) =>
    apiFetch<FetchSubtitleResponse>(PATHS.assetSubtitleFetch(id), { method: "POST" }),

  /** 本地 whisper 转写：只入队，不同步等待（分钟级任务）。 */
  transcribeSubtitles: (id: string) =>
    apiFetch<TranscribeStartResponse>(PATHS.assetSubtitleTranscribe(id), { method: "POST" }),

  /** 轮询最近一次转写任务状态。 */
  transcribeStatus: (id: string, signal?: AbortSignal) =>
    apiFetch<TranscribeStatusDTO>(PATHS.assetSubtitleTranscribe(id), { signal }),

  /** 字幕检索：按台词搜，命中带时间码；`semantic: true` 走窗口向量。 */
  searchSubtitles: (request: SubtitleSearchRequest, signal?: AbortSignal) =>
    apiFetch<SubtitleSearchResponse>(PATHS.subtitleSearch, {
      method: "POST",
      body: request,
      signal,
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

  merge: (request: MergeTagsRequest) =>
    apiFetch<MergeTagsResponse>(PATHS.tagsMerge, { method: "POST", body: request }),

  clearAssociations: (id: string) =>
    apiFetch<ClearTagAssociationsResponse>(PATHS.tagAssociations(id), { method: "DELETE" }),

  attach: (assetId: string, tagIds: string[]) =>
    apiFetch<void>(PATHS.assetTags(assetId), {
      method: "POST",
      body: { tag_ids: tagIds } satisfies AttachTagsRequest,
    }),

  detach: (assetId: string, tagId: string) =>
    apiFetch<void>(PATHS.assetTag(assetId, tagId), { method: "DELETE" }),
};

/** 画布：手动摆放的节点 + 连线，节点模型对齐 JSON Canvas。 */
export const boardsApi = {
  list: () => apiFetch<BoardDTO[]>(PATHS.boards),

  create: (request: CreateBoardRequest) =>
    apiFetch<BoardDTO>(PATHS.boards, { method: "POST", body: request }),

  detail: (id: string) => apiFetch<BoardDetailDTO>(PATHS.board(id)),

  update: (id: string, patch: UpdateBoardRequest) =>
    apiFetch<BoardDTO>(PATHS.board(id), { method: "PATCH", body: patch }),

  remove: (id: string) => apiFetch<void>(PATHS.board(id), { method: "DELETE" }),

  /** 新建节点：text 节点只传 text，file / link 节点传 asset_id。 */
  createNode: (id: string, request: CreateBoardNodeRequest) =>
    apiFetch<BoardNodeDTO>(PATHS.boardNodes(id), { method: "POST", body: request }),

  updateNode: (id: string, nodeId: string, patch: UpdateBoardNodeRequest) =>
    apiFetch<BoardNodeDTO>(PATHS.boardNode(id, nodeId), { method: "PATCH", body: patch }),

  removeNode: (id: string, nodeId: string) =>
    apiFetch<void>(PATHS.boardNode(id, nodeId), { method: "DELETE" }),

  /** 从素材库批量导入为节点（幂等）。 */
  importNodes: (id: string, request: ImportBoardNodesRequest) =>
    apiFetch<BoardDetailDTO>(PATHS.boardNodesImport(id), { method: "POST", body: request }),

  createEdge: (id: string, request: CreateBoardEdgeRequest) =>
    apiFetch<BoardEdgeDTO>(PATHS.boardEdges(id), { method: "POST", body: request }),

  removeEdge: (id: string, edgeId: string) =>
    apiFetch<void>(PATHS.boardEdge(id, edgeId), { method: "DELETE" }),
};

export const searchApi = {
  /** 有 query / 筛选条件时走这个接口，不要和 `assetsApi.list` 混用。 */
  search: (request: SearchRequest) =>
    apiFetch<AssetListResponse>(PATHS.search, { method: "POST", body: request }),

  /** 按筛选全选：只取命中的 id，不拉完整 DTO。 */
  ids: (request: SearchRequest) =>
    apiFetch<SearchIdsResponse>(PATHS.searchIds, { method: "POST", body: request }),
};

export const trashApi = {
  list: (page = 1, pageSize = 50) =>
    apiFetch<AssetListResponse>(PATHS.trash, {
      query: { page, page_size: pageSize },
    }),

  /** 彻底删除回收站条目；默认不删磁盘。 */
  purge: (id: string, deleteFile = false) =>
    apiFetch<void>(PATHS.trashItem(id), {
      method: "DELETE",
      query: { delete_file: deleteFile },
    }),

  empty: (deleteFile = false) =>
    apiFetch<{ purged: number }>(PATHS.trashEmpty, {
      method: "POST",
      body: { delete_file: deleteFile },
    }),
};

export const watchRootsApi = {
  list: () => apiFetch<WatchRootDTO[]>(PATHS.watchRoots),

  create: (req: CreateWatchRootRequest) =>
    apiFetch<WatchRootDTO>(PATHS.watchRoots, { method: "POST", body: req }),

  remove: (id: string) => apiFetch<void>(PATHS.watchRoot(id), { method: "DELETE" }),

  /** 已入库路径聚合的下一级子目录；`rel` 为相对监控根的路径。 */
  subfolders: (id: string, rel?: string) =>
    apiFetch<WatchSubfolderDTO[]>(PATHS.watchSubfolders(id), {
      query: { rel: rel || undefined },
    }),

  /**
   * 绑定指定库的监控目录操作（设置页跨库管理用）。
   *
   * 默认那组方法不带 libraryId——它们是 React Query 的 `queryFn`，签名必须是无参，
   * 否则框架会把 context 对象当参数传进来。设置页要管理"非当前库"时改用这组，
   * 每个请求显式带上目标库 id。
   */
  forLibrary: (libraryId: string) => ({
    list: () => apiFetch<WatchRootDTO[]>(PATHS.watchRoots, { libraryId }),
    create: (req: CreateWatchRootRequest) =>
      apiFetch<WatchRootDTO>(PATHS.watchRoots, { method: "POST", body: req, libraryId }),
    remove: (id: string) =>
      apiFetch<void>(PATHS.watchRoot(id), { method: "DELETE", libraryId }),
  }),
};

export const virtualFoldersApi = {
  tree: () => apiFetch<VirtualFolderNodeDTO[]>(PATHS.virtualFoldersTree),

  create: (req: CreateVirtualFolderRequest) =>
    apiFetch<VirtualFolderDTO>(PATHS.virtualFolders, { method: "POST", body: req }),

  update: (id: string, patch: UpdateVirtualFolderRequest) =>
    apiFetch<VirtualFolderDTO>(PATHS.virtualFolder(id), { method: "PATCH", body: patch }),

  /** 移动 / 排序：一次操作同时表达「换父级」与「在同级中的位置」。 */
  move: (id: string, req: MoveVirtualFolderRequest) =>
    apiFetch<VirtualFolderDTO>(PATHS.virtualFolderMove(id), { method: "POST", body: req }),

  remove: (id: string) => apiFetch<void>(PATHS.virtualFolder(id), { method: "DELETE" }),

  addMembers: (id: string, assetIds: string[]) =>
    apiFetch<VirtualFolderMembersResponse>(PATHS.virtualFolderMembers(id), {
      method: "POST",
      body: { asset_ids: assetIds } satisfies VirtualFolderMembersRequest,
    }),

  removeMembers: (id: string, assetIds: string[]) =>
    apiFetch<VirtualFolderMembersResponse>(PATHS.virtualFolderMembers(id), {
      method: "DELETE",
      body: { asset_ids: assetIds } satisfies VirtualFolderMembersRequest,
    }),
};

export const modelsApi = {
  list: () => apiFetch<ModelStatusDTO[]>(PATHS.models),

  preferences: () => apiFetch<ModelPreferencesDTO>(PATHS.modelsPreferences),

  updatePreferences: (patch: UpdateModelPreferencesRequest) =>
    apiFetch<ModelPreferencesDTO>(PATHS.modelsPreferences, {
      method: "PATCH",
      body: patch,
    }),

  status: (id: string) => apiFetch<ModelStatusDTO>(PATHS.modelStatus(id)),

  install: (id: string) =>
    apiFetch<void>(PATHS.modelInstall(id), { method: "POST" }),

  cancel: (id: string) =>
    apiFetch<void>(PATHS.modelCancel(id), { method: "POST" }),

  uninstall: (id: string) =>
    apiFetch<void>(PATHS.model(id), { method: "DELETE" }),
};

export const toolsApi = {
  list: () => apiFetch<ToolStatusDTO[]>(PATHS.tools),

  status: (id: string) => apiFetch<ToolStatusDTO>(PATHS.toolStatus(id)),

  /** 真联网查上游最新版；失败多为网络不可达，界面要给出可操作提示。 */
  latest: (id: string) => apiFetch<ToolReleaseDTO>(PATHS.toolLatest(id)),

  install: (id: string, request: InstallToolRequest = {}) =>
    apiFetch<void>(PATHS.toolInstall(id), { method: "POST", body: request }),

  cancel: (id: string) => apiFetch<void>(PATHS.toolCancel(id), { method: "POST" }),

  uninstall: (id: string) => apiFetch<void>(PATHS.tool(id), { method: "DELETE" }),

  preferences: () => apiFetch<ToolPreferencesDTO>(PATHS.toolsPreferences),

  updatePreferences: (patch: UpdateToolPreferencesRequest) =>
    apiFetch<ToolPreferencesDTO>(PATHS.toolsPreferences, {
      method: "PATCH",
      body: patch,
    }),
};

/** `POST /api/import/url`：远程图片入库（浏览器扩展 / 内置嗅探共用）。 */
export interface ImportUrlRequest {
  url: string;
  referer?: string;
  file_name?: string;
}

export interface ImportUrlResponse {
  asset_id: string;
  deduped: boolean;
  file_name: string;
}

export const importApi = {
  fromUrl: (request: ImportUrlRequest) =>
    apiFetch<ImportUrlResponse>(`${PREFIX}/import/url`, {
      method: "POST",
      body: request,
    }),
};

export const collectApi = {
  status: () => apiFetch<CollectStatusDTO>(PATHS.collect),

  /** 同步搜索：服务端顺序解析每条结果，3 条约 5s、8 条约 10s。 */
  search: (keyword: string, provider: string, limit: number) =>
    apiFetch<CollectSearchResponseDTO>(
      `${PATHS.collectSearch}?q=${encodeURIComponent(keyword)}&provider=${encodeURIComponent(
        provider,
      )}&limit=${limit}`,
    ),

  /** 链接解析（yt-dlp -J），可能较慢。 */
  probe: (request: ProbeRequest) =>
    apiFetch<ProbeResultDTO>(PATHS.collectProbe, { method: "POST", body: request }),

  /** 解析并开始下载：直链 → aria2，页面链 → yt-dlp（迭代 30）。 */
  resolve: (request: ResolveDownloadRequest) =>
    apiFetch<ResolveDownloadResponse>(PATHS.collectResolve, { method: "POST", body: request }),

  /** 批量 HTTP(S) 直链下载（aria2）。 */
  createDownloads: (request: CreateDirectDownloadsRequest) =>
    apiFetch<CreateDirectDownloadsResponse>(PATHS.downloads, { method: "POST", body: request }),

  tasks: () => apiFetch<DownloadTaskDTO[]>(PATHS.collectTasks),

  create: (request: CreateDownloadRequest) =>
    apiFetch<DownloadTaskDTO>(PATHS.collectTasks, { method: "POST", body: request }),

  pause: (id: string) =>
    apiFetch<void>(PATHS.collectTaskPause(id), { method: "POST" }),

  resume: (id: string) =>
    apiFetch<void>(PATHS.collectTaskResume(id), { method: "POST" }),

  cancel: (id: string) =>
    apiFetch<void>(PATHS.collectTaskCancel(id), { method: "POST" }),

  remove: (id: string) =>
    apiFetch<void>(PATHS.collectTask(id), { method: "DELETE" }),
};

/**
 * 网页素材（迭代 23）：链接与摘录都是普通素材，建完直接出现在素材列表里。
 * 链接按网址幂等，重复收藏返回原记录（`deduped=true`）。
 */
export const webAssetsApi = {
  createLink: (request: CreateLinkRequest) =>
    apiFetch<CreateWebAssetResponse>(PATHS.assetLinks, { method: "POST", body: request }),

  createText: (request: CreateTextRequest) =>
    apiFetch<CreateWebAssetResponse>(PATHS.assetTexts, { method: "POST", body: request }),

  /** 网页剪藏：正文 markdown + 图片落地（迭代 24）。 */
  createClip: (request: CreateClipRequest) =>
    apiFetch<ClipCreateResponse>(PATHS.assetClips, { method: "POST", body: request }),

  /** 网页截图 PNG 入库（迭代 25）。元信息走 query，字节走 body。 */
  createScreenshot: (blob: Blob, query: ScreenshotQuery) =>
    apiFetchRaw<ScreenshotCreateResponse>(PATHS.assetScreenshots, {
      method: "POST",
      body: blob,
      contentType: "image/png",
      query: {
        page_url: query.page_url,
        title: query.title,
        kind: query.kind,
      },
    }),
};

/** 应用偏好设置：跨库全局 KV，读写都不带库前缀。 */
export const settingsApi = {
  get: () => apiFetch<AppSettingsDTO>(PATHS.settings),

  /** 只提交要改的 key；传空串表示恢复服务端默认值。 */
  update: (values: Record<string, string>) =>
    apiFetch<AppSettingsDTO>(PATHS.settings, {
      method: "PATCH",
      body: { values } satisfies UpdateSettingsRequest,
    }),
};

export const systemApi = {
  health: () => apiFetch<HealthResponse>(PATHS.health),
  /**
   * SSE 地址。`serverBase` 是壳给出的源（如 `http://127.0.0.1:18321`），
   * **不要**带 `/{library_id}`——事件是进程级广播，由前端单例连接。
   */
  eventsUrl: (serverBase: string) => `${serverBase.replace(/\/+$/, "")}${PATHS.events}`,
};

/** 物理多库：列出 / 新建 / 移除登记 / 设默认。换库 = 换 URL，不是 HTTP 动作。 */
export const librariesApi = {
  list: () => apiFetch<LibraryListResponse>(PATHS.libraries),
  create: (payload: CreateLibraryRequest) =>
    apiFetch<CreateLibraryResponse>(PATHS.libraries, {
      method: "POST",
      body: payload,
    }),
  remove: (id: string) => apiFetch<void>(PATHS.libraryById(id), { method: "DELETE" }),
  /** 改库名：只改展示名，库地址与数据都不动。 */
  update: (id: string, payload: UpdateLibraryRequest) =>
    apiFetch<LibraryDTO>(PATHS.libraryById(id), { method: "PATCH", body: payload }),
  /** 设为默认库：裸 `/api/...` 与采集缺省落点。 */
  setDefault: (id: string) =>
    apiFetch<LibraryDTO>(PATHS.libraryDefault(id), { method: "POST" }),

  /** 库元数据清单：只读，用于备份对话框摘要。 */
  metadata: (id: string) => apiFetch<LibraryMetadata>(PATHS.libraryMetadata(id)),

  /** 备份 / 导出元数据；返回写出的目录或文件路径。 */
  exportLibrary: (id: string, payload: ExportLibraryRequest) =>
    apiFetch<ExportLibraryResponse>(PATHS.libraryExport(id), {
      method: "POST",
      body: payload,
    }),
};

/**
 * 任务中心（迭代 28 / D-084，收窄）。
 *
 * 下载 / 模型 / 工具；下载另含最近完成。
 */
export const tasksApi = {
  summary: () => apiFetch<TaskSummaryDTO>(PATHS.tasks),

  cancel: (source: TaskSource, id: string) =>
    apiFetch<void>(PATHS.taskCancel(source, id), { method: "POST" }),

  retry: (source: TaskSource, id: string) =>
    apiFetch<void>(PATHS.taskRetry(source, id), { method: "POST" }),

  pause: (source: TaskSource, id: string) =>
    apiFetch<void>(PATHS.taskPause(source, id), { method: "POST" }),

  resume: (source: TaskSource, id: string) =>
    apiFetch<void>(PATHS.taskResume(source, id), { method: "POST" }),

  remove: (source: TaskSource, id: string) =>
    apiFetch<void>(PATHS.taskRemove(source, id), { method: "DELETE" }),
};

/** 扫描 / 分析失败等应用内通知。 */
export const notificationsApi = {
  list: () => apiFetch<NotificationListDTO>(PATHS.notifications),

  markRead: (id: string) =>
    apiFetch<void>(PATHS.notificationRead(id), { method: "POST" }),

  markAllRead: () =>
    apiFetch<void>(PATHS.notificationsReadAll, { method: "POST" }),

  remove: (id: string) =>
    apiFetch<void>(PATHS.notification(id), { method: "DELETE" }),
};