// 与 crates/api-contract 中的 Rust DTO 保持一致（字段名 snake_case，可选字段用 `?`）。
// 修改任意一侧时，必须同步另一侧。

// ============ 通用 ============
export interface HealthResponse {
  status: string;
  version: string;
}

export interface ErrorBody {
  code: string;
  message: string;
  details?: string;
}

export interface ErrorResponse {
  error: ErrorBody;
}

// ============ 应用偏好设置（全局 KV） ============
/** GET /api/settings 响应：已知 key → 当前生效值（默认值 + 用户覆盖）。 */
export interface AppSettingsDTO {
  values: Record<string, string>;
}

/** PATCH /api/settings 请求体：只提交要改的 key；空串 = 恢复默认。 */
export interface UpdateSettingsRequest {
  values: Record<string, string>;
}

// ============ 物理多库 ============
export interface LibraryDTO {
  id: string;
  name: string;
  root: string;
  last_opened: string;
  current: boolean;
}

export interface LibraryListResponse {
  libraries: LibraryDTO[];
  current_id?: string;
}

export interface CreateLibraryRequest {
  name: string;
  root: string;
}

export interface CreateLibraryResponse {
  library: LibraryDTO;
}

/** 修改库信息：目前只有名称（库目录与 id 是身份，不可改）。 */
export interface UpdateLibraryRequest {
  name: string;
}

/** 库备份 / 元数据导出范围。`database` 含 db 快照 + 元数据，`all` 再加库内文件。 */
export type LibraryExportKind = "metadata" | "database" | "all";

export interface ExportLibraryRequest {
  target_dir: string;
  /** 缺省 = database（合同侧默认），前端总是显式传。 */
  kind?: LibraryExportKind;
}

/** `path`：备份目录（database/all）或单个 json 文件（metadata）。 */
export interface ExportLibraryResponse {
  path: string;
  files_written: number;
  bytes_written: number;
}

/** 元数据清单里的计数；`assets` 只数未进回收站的记录。 */
export interface LibraryCounts {
  assets: number;
  trashed: number;
  files: number;
  links: number;
  texts: number;
  managed: number;
  tags: number;
  folders: number;
  boards: number;
  subtitles: number;
  watch_roots: number;
}

export interface LibraryTagSummary {
  name: string;
  color: string;
  assets: number;
}

export interface LibraryFolderSummary {
  id: string;
  parent_id?: string;
  name: string;
  assets: number;
}

export interface LibraryBoardSummary {
  id: string;
  name: string;
  nodes: number;
  updated_at: string;
}

export interface LibraryWatchRootSummary {
  path: string;
  recursive: boolean;
}

/** 库元数据清单：可读、体积有界，不含向量/画布正文/文件字节。 */
export interface LibraryMetadata {
  id: string;
  name: string;
  format_version: number;
  created_at: string;
  root: string;
  exported_at: string;
  counts: LibraryCounts;
  tags: LibraryTagSummary[];
  folders: LibraryFolderSummary[];
  boards: LibraryBoardSummary[];
  watch_roots: LibraryWatchRootSummary[];
}

// ============ 扫描 ============
export type ScanState = "running" | "done" | "failed" | "cancelled";

/** 添加文件夹/文件时的存储策略：原地索引 / 复制进库 / 移动进库。 */
export type ScanMode = "index" | "copy" | "move" | "auto";

export interface ScanRequest {
  paths: string[];
  /** 缺省为原地索引；复制/移动会把文件拷进库内。 */
  mode?: ScanMode;
  /**
   * 复制/移动进库后按源目录层级建同名虚拟文件夹（`copy` / `move` 才生效）。
   * 服务端做，因为相对路径只有遍历器知道。
   */
  mirror_folders?: boolean;
}

export interface ScanResponse {
  scan_id: string;
}

export interface ScanStatusResponse {
  scan_id: string;
  scanned: number;
  total: number;
  /** 真正新入库的个数（`scanned` 是处理数，两者不同）。 */
  inserted: number;
  /** 被导入过滤规则挡掉的个数。 */
  filtered: number;
  /** 其它跳过原因：无扩展名、超过 4GB、读取失败。 */
  skipped: number;
  /** 本次按源目录新建的虚拟文件夹个数（`mirror_folders` 才可能非 0）。 */
  mirrored_folders: number;
  state: ScanState;
  error?: string;
}

/** 导入过滤规则（迭代 34）：gitignore 语法，全局一套、相对每个扫描根生效。 */
export interface ScanFilterResponse {
  content: string;
  defaults: string;
  warnings: ScanFilterWarning[];
}

export interface ScanFilterWarning {
  /** 行号，从 1 开始。 */
  line: number;
  message: string;
}

export interface UpdateScanFilterRequest {
  content: string;
}

// ============ 标签 ============
export interface TagDTO {
  id: string;
  name: string;
  color: string;
  /** 活跃素材关联数；列表接口返回，其它场景可能为 0。 */
  asset_count?: number;
}

export interface CreateTagRequest {
  name: string;
  color?: string;
}

export interface UpdateTagRequest {
  name?: string;
  color?: string;
}

export interface AttachTagsRequest {
  tag_ids: string[];
}

export interface MergeTagsRequest {
  source_ids: string[];
  target_id: string;
}

export interface MergeTagsResponse {
  moved: number;
  deleted_sources: number;
}

export interface ClearTagAssociationsResponse {
  cleared: number;
}

// ============ 素材 ============
/**
 * 素材种类：本地文件 / 网页链接 / 选中文本。
 * 链接与摘录也是一条素材，列表、搜索、标签、回收站都复用同一套。
 */
export type AssetKind = "file" | "link" | "text";

/**
 * 截图来源。**不是** `AssetKind`：截图仍是 `file` 素材，这一列只标「怎么来的」，
 * 卡片据此打「整页 / 区域截图」角标（等价于服务端 `CaptureKind`）。
 */
export type CaptureKind = "page" | "region";

/**
 * 存储归属：回答「搬库时这个素材跟不跟着走」（等价于服务端 `StorageMode`）。
 *
 * - `reference`：原地索引外部文件夹里的文件，库里只存路径，搬库时不动；
 * - `managed`：复制/移动进库（或导入、截图、下载）的副本，随库搬迁。
 */
export type StorageMode = "reference" | "managed";

export interface AssetDTO {
  id: string;
  /** 缺省按 file 处理（老数据没有这个字段）。 */
  kind?: AssetKind;
  /** file 时是磁盘路径，link 时是网址，text 时是空串。 */
  file_path: string;
  file_name: string;
  /** 缺省按 reference 处理：链接/摘录没有文件，不算托管。 */
  storage_mode?: StorageMode;
  extension?: string;
  mime_type?: string;
  file_size?: number;
  width?: number;
  height?: number;
  duration_ms?: number;
  fps?: number;
  /** 音频采样率（Hz）。 */
  sample_rate?: number;
  /** 音频声道数。 */
  channels?: number;
  color_dominant?: string;
  /** Top 5 调色板，元素是小写 #rrggbb。 */
  color_palette?: string[];
  platform_source?: string;
  /** 采集下载的原始链接；手动导入的素材没有来源。 */
  source_url?: string;
  /** 1–5 星；未评分时省略。 */
  rating?: number;
  /** 用户备注 / 描述。 */
  description?: string;
  /**
   * 剪藏正文（markdown）。只有详情接口返回；列表与搜索不带，
   * 避免一页 50 条各带几万字。图片是 `mf-asset://<id>` 占位，渲染前替换成真实地址。
   */
  content?: string;
  /** 有没有剪藏正文。列表也返回，卡片靠它区分「剪藏」与「纯链接」。 */
  has_content?: boolean;
  /** 截图来源；普通素材没有这个字段。 */
  capture_kind?: CaptureKind;
  usage_status: number;
  tags: TagDTO[];
  has_thumbnail: boolean;
  created_at: string;
  updated_at: string;
  /** 软删除时间；回收站列表会带上。 */
  deleted_at?: string;
  /**
   * 语义检索命中分数（L2 归一后的点积 ≈ 余弦，越大越相似）。
   * 只有 `/api/search` 的语义分支返回；列表/详情/回收站没有这个字段。
   */
  score?: number;
}

export interface AssetListResponse {
  items: AssetDTO[];
  total: number;
  page: number;
  page_size: number;
}

/** 缩略图三档尺寸，服务端预生成。 */
export type ThumbnailSize = "small" | "medium" | "large";

export type SortField = "created_at" | "file_name" | "file_size" | "duration_ms";
export type SortOrder = "asc" | "desc";

/**
 * `GET /api/assets` 的查询参数（兼容入口；语义等同空条件的 `POST /api/search`）。
 * 前端列表请用 `SearchRequest` + `searchApi.search`。
 */
export interface AssetListQuery {
  page?: number;
  page_size?: number;
  sort?: SortField;
  order?: SortOrder;
}

export interface UpdateAssetRequest {
  usage_status?: number;
  platform_source?: string;
  /** 传空串清空。 */
  description?: string;
  /** 采集来源链接；传空串清空，非 http(s) 前缀会被拒。 */
  source_url?: string;
  /** 1–5；传 0 清除评分。 */
  rating?: number;
}

// ============ 批量操作 ============
export type BatchAction = "add_tags" | "remove_tags" | "delete" | "update";

/** POST /api/assets/batch 请求体，asset_ids 上限 500。 */
export interface BatchRequest {
  action: BatchAction;
  asset_ids: string[];
  tag_ids?: string[];
  usage_status?: number;
  platform_source?: string;
  delete_file?: boolean;
}

/** affected = 实际变更行数；skipped = 不存在/已软删的素材数。 */
export interface BatchResponse {
  affected: number;
  skipped: number;
}

// ============ 导出到本地目录 ============
export interface ExportAssetsRequest {
  asset_ids: string[];
  target_dir: string;
  mark_exported?: boolean;
}

export interface ExportFailure {
  asset_id: string;
  file_name: string;
  reason: string;
}

export interface ExportAssetsResponse {
  /** 成功导出的素材数（多虚拟夹归属仍算 1）。 */
  exported: number;
  /** 实际写出的文件数（多归属会多于 exported）。 */
  files_written: number;
  /** link/text 等无实体文件的素材数。 */
  skipped: number;
  failed?: ExportFailure[];
}

// ============ 重复检测 ============
/** 一组 full_hash 相同的素材，items 至少 2 条、最多 10 条。 */
export interface DuplicateGroup {
  full_hash: string;
  file_size?: number;
  items: AssetDTO[];
}

export interface DuplicateListResponse {
  groups: DuplicateGroup[];
  total_groups: number;
  wasted_bytes: number;
}

/** 搜索/筛选条件：`POST /api/search` 与 `/api/search/ids` 共用。 */
export interface FilterCondition {
  query?: string;
  /** 关键词搜索限定字段；缺省 `all`。只作用于 `query` 的 FTS 分支，语义检索忽略。 */
  search_field?: "all" | "name" | "description" | "name_description" | "tags";
  tags?: string[];
  extensions?: string[];
  min_width?: number;
  max_width?: number;
  min_height?: number;
  max_height?: number;
  /** 长边（max(width, height)）下/上界（像素）。 */
  min_long_edge?: number;
  max_long_edge?: number;
  /** 精确星级多选：1–5 星；0 代表未评分。 */
  ratings?: number[];
  /** 形状多选：横图 / 竖图 / 方图。 */
  orientations?: Array<"landscape" | "portrait" | "square">;
  min_duration_ms?: number;
  max_duration_ms?: number;
  min_file_size?: number;
  max_file_size?: number;
  /** 修改时间下界（含，RFC3339）；无文件系统 mtime 的素材回落 created_at。 */
  modified_after?: string;
  /** 修改时间上界（含，RFC3339）。 */
  modified_before?: string;
  usage_status?: number;
  platform_source?: string;
  /** 主色相近匹配（服务端按 HSV 色相容差，约色环 ±10%）。 */
  color_dominant?: string;
  /** 需要取反的筛选字段名列表（extensions / tags / ratings 等）。 */
  exclude?: string[];
  /** 绝对路径前缀（与 watch root / 入库 normalize 一致）。 */
  path_prefix?: string;
  /** 缺省 true；false 时只含该目录下直接文件。 */
  include_subfolders?: boolean;
  /** 虚拟文件夹直接成员（不含子夹递归）。 */
  virtual_folder_id?: string;
  /** 只看未分类素材：无标签、无虚拟文件夹且不在真实文件夹下；与其它归属条件互斥。 */
  unclassified?: boolean;
  /** 自然语言语义检索；与 query 同时存在时服务端优先语义。 */
  semantic_query?: string;
  /** 文件名优先、语义兜底：与 query / semantic_query 同时传时先跑 FTS，零命中再走语义。 */
  semantic_fallback?: boolean;
  /** 以库内素材找相似。 */
  similar_to_asset_id?: string;
}

// ============ 画布（替代智能合集的入口） ============
// 节点模型对齐 Obsidian Canvas / JSON Canvas：
// `text` / `file` / `link` / `group` 四值与规范一致，另扩 `shape` 标注图形；
// 坐标与尺寸都显式存储，前端与服务端都不做自动布局。

/** 节点类型：前四值对齐 JSON Canvas，`shape` 是标注图形扩展。 */
export type BoardNodeType = "text" | "file" | "link" | "group" | "shape";

/** 连线锚点：节点的四条边。 */
export type BoardEdgeSide = "top" | "right" | "bottom" | "left";
/** 连线端点样式。 */
export type BoardEdgeEnd = "none" | "arrow";
/** 自由端点坐标：自由箭头允许两端不挂节点。 */
export interface BoardPoint {
  x: number;
  y: number;
}

export interface BoardDTO {
  id: string;
  name: string;
  /** 画板描述，可空串。 */
  description: string;
  /** 节点数（不含 group 分组框与 shape 标注图形）。 */
  item_count: number;
  created_at: string;
  updated_at: string;
}

/** 存进 boards.content 的画布文档（nodes + edges）。 */
export interface BoardContent {
  nodes: BoardContentNode[];
  edges: BoardContentEdge[];
}

export interface BoardContentNode {
  id: string;
  type: BoardNodeType;
  text?: string;
  asset_id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z?: number;
  color?: string;
  /** text 节点外观：card / note / plain。 */
  variant?: string;
  /** shape 节点形态：rect / ellipse / diamond。 */
  shape_kind?: string;
  fill?: string;
  stroke?: string;
  stroke_width?: number;
  locked?: boolean;
}

export interface BoardContentEdge {
  id: string;
  source_node_id?: string;
  target_node_id?: string;
  from_side?: BoardEdgeSide;
  to_side?: BoardEdgeSide;
  from_end?: BoardEdgeEnd;
  to_end?: BoardEdgeEnd;
  label?: string;
  color?: string;
  from_point?: BoardPoint;
  to_point?: BoardPoint;
  /** edge（默认）或 arrow（自由箭头）。 */
  kind?: string;
  /** smoothstep（默认）/ straight / step。 */
  style?: string;
  stroke_width?: number;
}

/** 节点引用的素材摘要：画布渲染用，随节点一起返回。 */
export interface BoardAssetSummary {
  id: string;
  file_name: string;
  kind: string;
  extension?: string;
  width?: number;
  height?: number;
  has_thumbnail: boolean;
  source_url?: string;
}

export interface BoardNodeDTO {
  id: string;
  /** 服务端序列化成 `type`，与 JSON Canvas 的字段名一致。 */
  type: BoardNodeType;
  /** text 节点是正文；group 节点是分组标签；shape 是图形内文字；其余为空。 */
  text?: string;
  /** file / link 节点才带。 */
  asset?: BoardAssetSummary;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  color?: string;
  variant?: string;
  shape_kind?: string;
  fill?: string;
  stroke?: string;
  stroke_width?: number;
  locked?: boolean;
}

export interface BoardEdgeDTO {
  id: string;
  source_node_id?: string;
  target_node_id?: string;
  from_side?: BoardEdgeSide;
  to_side?: BoardEdgeSide;
  from_end?: BoardEdgeEnd;
  to_end?: BoardEdgeEnd;
  label?: string;
  color?: string;
  from_point?: BoardPoint;
  to_point?: BoardPoint;
  kind?: string;
  style?: string;
  stroke_width?: number;
}

export interface BoardDetailDTO {
  board: BoardDTO;
  nodes: BoardNodeDTO[];
  edges: BoardEdgeDTO[];
}

/** 素材反查画布引用：一个素材在同一张画布可能出现多次。 */
export interface AssetBoardRefDTO {
  board_id: string;
  board_name: string;
  node_id: string;
  node_type: string;
}

export interface CreateBoardRequest {
  name: string;
  description?: string;
}

export interface UpdateBoardRequest {
  name?: string;
  description?: string;
  /** 整份画布 JSON；传了就整表替换 content。 */
  content?: BoardContent;
}

// ============ 搜索 ============
/**
 * 语义检索引擎：`clip` 走图片-文本跨模态，`text` 走 description 文本向量，
 * `subtitle` 走字幕窗口向量（迭代 22 / D-069）。三个空间不可比，服务端按这个字段三选一；
 * 非法值回落 `clip`。
 */
export type SemanticEngine = "clip" | "text" | "subtitle";

/** `POST /api/search` 结果形态；缺省素材列表。 */
export type SearchResultKind = "assets" | "subtitle_hits";

export interface SearchRequest extends FilterCondition {
  /** 缺省 `assets`；`subtitle_hits` 时响应为字幕句命中。 */
  result?: SearchResultKind;
  /** 缺省 `text`；`similar_to_asset_id` 恒走 `clip`。字幕句语义检索用 `subtitle`。 */
  semantic_engine?: SemanticEngine;
  sort?: SortField;
  order?: SortOrder;
  page?: number;
  page_size?: number;
}

/** POST /api/search/ids 响应：只含 id，不拉完整素材详情。 */
export interface SearchIdsResponse {
  ids: string[];
  total: number;
}

// ============ 监控目录（迭代 05） ============
export interface WatchRootDTO {
  id: string;
  path: string;
  recursive: boolean;
  created_at: string;
}

/** GET /api/watch-roots/{id}/subfolders */
export interface WatchSubfolderDTO {
  name: string;
  path_prefix: string;
  asset_count: number;
}

export interface CreateWatchRootRequest {
  path: string;
  /** 缺省 true。 */
  recursive?: boolean;
}

/** POST /api/watch-roots 的处理结果；监控根集合始终保持互不包含的极大根。 */
export type WatchRootCreateOutcome =
  | "added"
  | "already_added"
  | "already_covered"
  | "replaced";

/** POST /api/watch-roots 响应体。 */
export interface CreateWatchRootResponse {
  /** 生效的监控根：已覆盖/已存在时是原有那条根。 */
  root: WatchRootDTO;
  outcome: WatchRootCreateOutcome;
  /** outcome = replaced 时被自动合并掉的原有子根。 */
  replaced_roots: WatchRootDTO[];
}

/** `PATCH /api/watch-roots/{id}/rename` 请求体；真改磁盘目录名。 */
export interface RenameWatchFolderRequest {
  /** 新的目录名（仅最后一段，不含路径分隔符）。 */
  new_name: string;
  /** 监控根下的相对子目录；省略/空串表示重命名监控根本身。 */
  rel?: string;
}

export interface RenameWatchFolderResponse {
  name: string;
  /** 重命名后的规范化绝对路径。 */
  path: string;
}

/** SSE `watch://changed` 的载荷。 */
export interface WatchChangedPayload {
  path: string;
  kind: "created" | "updated" | "removed";
}

// ============ 虚拟文件夹（迭代 12） ============
export interface VirtualFolderNodeDTO {
  id: string;
  parent_id?: string;
  name: string;
  /** 同级手动顺序（越小越前）；旧数据为 0，退化为按名称排。 */
  sort_order: number;
  created_at: string;
  updated_at: string;
  asset_count: number;
  children: VirtualFolderNodeDTO[];
}

/** `GET/PUT /api/virtual-folders/tree`：整棵树 + 文档级 `updated_at`（乐观锁）。 */
export interface VirtualFolderTreeDTO {
  updated_at: string;
  tree: VirtualFolderNodeDTO[];
}

/** 整树替换；`updated_at` 必须等于当前文档版本，否则 409。 */
export interface PutVirtualFolderTreeRequest {
  updated_at: string;
  tree: VirtualFolderNodeDTO[];
}

export interface VirtualFolderMembersRequest {
  asset_ids: string[];
}

export interface VirtualFolderMembersResponse {
  affected: number;
  skipped: number;
}

// ============ 本地模型（迭代 13） ============
export type ModelState =
  | "not_installed"
  | "downloading"
  | "verifying"
  | "ready"
  | "failed"
  | "cancelled";

export type DownloadSource = "official" | "domestic";

export interface ModelStatusDTO {
  id: string;
  name: string;
  role: string;
  description: string;
  license: string;
  size_bytes: number;
  state: ModelState;
  progress: number;
  enabled: boolean;
  error?: string;
}

export interface ModelPreferencesDTO {
  source: DownloadSource;
  domestic_base: string;
  enabled: Record<string, string>;
}

export interface UpdateModelPreferencesRequest {
  source?: DownloadSource;
  domestic_base?: string;
  enable_model_id?: string;
  disable_role?: string;
}

// ============ 外部工具 ffmpeg / yt-dlp（迭代 17） ============
export type ToolState =
  | "not_installed"
  | "downloading"
  | "extracting"
  | "verifying"
  | "ready"
  | "failed"
  | "cancelled";

/** managed = 设置页下的副本（可删）；sidecar / path / override 都是外部已有的。 */
export type ToolOrigin = "managed" | "sidecar" | "path" | "override";

export interface ToolStatusDTO {
  id: string;
  name: string;
  description: string;
  license: string;
  homepage: string;
  state: ToolState;
  progress: number;
  bytes_downloaded: number;
  bytes_total: number;
  supported: boolean;
  support_note?: string;
  installed_version?: string;
  installed_path?: string;
  origin?: ToolOrigin;
  error?: string;
}

export interface ToolReleaseDTO {
  version: string;
  size_bytes: number;
  url: string;
  sha256?: string;
  published_at?: string;
}

export interface ToolPreferencesDTO {
  github_proxy: string;
}

export interface UpdateToolPreferencesRequest {
  github_proxy?: string;
}

export interface InstallToolRequest {
  version?: string;
}

// ============ 素材采集（迭代 18 / D-061） ============

export type CollectProvider = "bilibili" | "youtube";

export type CollectQuality = "best" | "p1080" | "p720" | "audio";

export interface CollectSearchItemDTO {
  id: string;
  title: string;
  url: string;
  provider: string;
  uploader?: string;
  duration_ms?: number;
  view_count?: number;
  thumbnail_url?: string;
}

export interface CollectSearchResponseDTO {
  provider: string;
  keyword: string;
  items: CollectSearchItemDTO[];
  cached: boolean;
  elapsed_ms: number;
}

export interface CollectStatusDTO {
  ready: boolean;
  ytdlp_version?: string;
  /** aria2-next 可用（通用直链，迭代 30） */
  aria2_ready?: boolean;
  aria2_version?: string;
  /** gallery-dl 可用（图集） */
  gallerydl_ready?: boolean;
  gallerydl_version?: string;
  ffmpeg_ready: boolean;
  download_dir: string;
  providers: string[];
  max_concurrent: number;
  note?: string;
}

export type DownloadState =
  | "queued"
  | "preparing"
  | "downloading"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export interface DownloadTaskDTO {
  id: string;
  /** 目标资源库 */
  library_id: string;
  /** 任务类型：direct / ytdlp / gallery_dl / torrent */
  kind: string;
  source: string;
  provider?: string;
  video_id?: string;
  url: string;
  title?: string;
  uploader?: string;
  duration_ms?: number;
  thumbnail_url?: string;
  quality: string;
  /** 来源解析方式：direct / ytdlp / gallerydl / torrent；与 engine 分离 */
  resolver_id?: string;
  /** 统一清晰度 id；yt-dlp 任务当前与 format_id 对齐，其余为 original */
  quality_id?: string;
  /** `ytdlp`（默认）/ `aria2` / `gallerydl` / `http` */
  engine?: string;
  /** 用户指定的输出文件名（不含目录） */
  file_name?: string | null;
  /** 用户指定的文件类型分类 */
  file_type?: string | null;
  /** 用户指定的后缀名（不带点） */
  extension?: string | null;
  state: DownloadState;
  progress: number;
  bytes_downloaded: number;
  bytes_total: number;
  speed_bps?: number;
  eta_seconds?: number;
  error?: string;
  file_path?: string;
  asset_id?: string;
  created_at: string;
  updated_at: string;
  /** 任务被领取开始执行的时间；直播录制用它做时长回退 */
  started_at?: string | null;
  finished_at?: string;
}

// ============ 采集解析 / 建任务契约 ============

/** 任务类型（可扩展）；本期实现 direct / ytdlp / gallery_dl / torrent / screenshot。 */
export type CollectKind =
  | "direct"
  | "ytdlp"
  | "gallery_dl"
  | "torrent"
  | "screenshot"
  | "live"
  | "magnet"
  | "stream"
  | "playlist"
  | "custom";

export type MediaType = "video" | "audio" | "image" | "playlist" | "unknown";

export interface DirectContent {
  url: string;
  canonical_url: string;
  file_name: string;
  extension?: string | null;
  size?: number | null;
  media_type: MediaType;
  cached: boolean;
  elapsed_ms: number;
}

export interface ProbeFormatDTO {
  format_id: string;
  selector: string;
  ext?: string | null;
  height?: number | null;
  fps?: number | null;
  vcodec?: string | null;
  acodec?: string | null;
  filesize?: number | null;
  protocol?: string | null;
  label: string;
  url?: string | null;
  format_note?: string | null;
  audio_ext?: string | null;
  http_headers?: Record<string, string> | null;
}

export interface YtdlpContent {
  url: string;
  canonical_url: string;
  title: string;
  uploader?: string | null;
  duration_ms?: number | null;
  thumbnail_url?: string | null;
  provider?: string | null;
  media_type: MediaType;
  is_playlist?: boolean;
  is_live?: boolean;
  entry_count?: number;
  formats: ProbeFormatDTO[];
  cached?: boolean;
  elapsed_ms?: number;
}

export interface GalleryItemDTO {
  index: number;
  url: string;
  file_name: string;
  extension?: string | null;
}

export interface GalleryDlContent {
  url: string;
  title: string;
  entry_count: number;
  items: GalleryItemDTO[];
}

export interface TorrentFileDTO {
  index: number;
  path: string;
  size: number;
}

export interface TorrentContent {
  token: string;
  name: string;
  total_size: number;
  files: TorrentFileDTO[];
  expires_at: string;
}

/** `POST /api/collect/probe` 响应：`{ kind, content }`。 */
export type ProbeResponseDTO =
  | { kind: "direct"; content: DirectContent }
  | { kind: "ytdlp"; content: YtdlpContent }
  | { kind: "gallery_dl"; content: GalleryDlContent }
  | { kind: "torrent"; content: TorrentContent };

/** 建任务公共可选项。 */
export interface TaskOptions {
  /** 目标库；缺省用默认采集库 */
  library_id?: string;
  /** 下载后的文件名（不含目录；后缀可省） */
  file_name?: string;
  /** 文件类型分类（自由文本，如 video / audio / image） */
  file_type?: string;
  /** 文件后缀名（不带点，如 mp4） */
  extension?: string;
  /** 防盗链 Referer，随任务落库 */
  referer?: string;
  /** 可选 User-Agent，随任务落库 */
  user_agent?: string;
  /** 原站 Cookie（防盗链 / 登录态），随任务落库供重试沿用；服务端不对外返回 */
  cookie?: string;
}

export interface DirectSelection extends TaskOptions {
  url: string;
}

export interface YtdlpSelection extends TaskOptions {
  url: string;
  quality?: string;
  /** 解析返回的格式选择器（如 `137+ba`）；为空则按 quality 走 */
  format_id?: string;
  title?: string;
  uploader?: string;
  duration_ms?: number;
  thumbnail_url?: string;
  provider?: string;
  /** 解析识别为直播间：建任务时服务端自动登记直播间监听并绑定录制场次 */
  is_live?: boolean;
}

export interface LiveSelection extends TaskOptions {
  url: string;
  stream_url: string;
  protocol?: string;
  ext?: string;
  format_id?: string;
  format_note?: string;
  title?: string;
  uploader?: string;
  thumbnail_url?: string;
  provider?: string;
}

export interface GalleryDlSelection extends TaskOptions {
  url: string;
  title?: string;
}

export interface TorrentSelection extends TaskOptions {
  token: string;
  /** 只下载这些文件序号（1 起）；缺省全部 */
  files?: number[];
}

/** 截图任务：PNG 字节以 base64 提交，服务端落盘后入队保存。 */
export interface ScreenshotSelection extends TaskOptions {
  /** PNG 的 base64（可带 `data:image/png;base64,` 前缀） */
  base64: string;
  /** 整页还是区域截图 */
  shot_kind?: "page" | "region";
  page_url?: string;
  title?: string;
}

/** `POST /api/collect/tasks` 请求体：`{ kind, selection }`。 */
export type CreateTaskRequest =
  | { kind: "direct"; selection: DirectSelection }
  | { kind: "ytdlp"; selection: YtdlpSelection }
  | { kind: "gallery_dl"; selection: GalleryDlSelection }
  | { kind: "torrent"; selection: TorrentSelection }
  | { kind: "screenshot"; selection: ScreenshotSelection }
  | { kind: "live"; selection: LiveSelection };

export interface ProbeRequest {
  url: string;
  referer?: string;
  cookie?: string;
  user_agent?: string;
}

// ============ 字幕（迭代 21 / D-066） ============

export interface SubtitleTrackDTO {
  lang: string;
  /** `downloaded` = 原站字幕；`asr` = 本地转写（迭代 22）。 */
  source: string;
  segment_count: number;
  created_at: string;
}

export interface SubtitleSegmentDTO {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface SubtitleSegmentsDTO {
  lang: string;
  source: string;
  segments: SubtitleSegmentDTO[];
}

export interface SubtitleHitDTO {
  asset_id: string;
  file_name: string;
  extension?: string;
  mime_type?: string;
  has_thumbnail: boolean;
  lang: string;
  start_ms: number;
  end_ms: number;
  text: string;
  context_before?: string;
  context_after?: string;
  /** 余弦相似度；只有语义模式返回（与 /api/search 的 score 同约定）。 */
  score?: number;
}

export interface SubtitleSearchResponse {
  items: SubtitleHitDTO[];
  total: number;
  asset_total: number;
  /** `trigram` / `like` / `semantic`，便于排查短词走的是哪条路径。 */
  matcher: string;
}

export interface FetchSubtitleResponse {
  /** `created` / `none` / `exists` */
  status: string;
  tracks: SubtitleTrackDTO[];
}

/** POST /api/assets/{id}/subtitles/transcribe 的启动结果（迭代 22）。 */
export interface TranscribeStartResponse {
  /** queued / running / exists / no_tool / no_model / unsupported / disabled */
  status: string;
  job_id?: string;
  message?: string;
  tracks: SubtitleTrackDTO[];
}

/** GET 同路径：最近一次转写任务的状态（前端按钮轮询用）。 */
export interface TranscribeStatusDTO {
  asset_id: string;
  /** none / pending / running / done / failed */
  state: string;
  job_id?: string;
  error?: string;
  started_at?: string;
  finished_at?: string;
}

// ============ 网页素材：链接 / 摘录（迭代 23） ============
/** `POST /api/assets/links` 请求体。 */
export interface CreateLinkRequest {
  url: string;
  title?: string;
}

/** `POST /api/assets/texts` 请求体；正文进素材的 `description`。 */
export interface CreateTextRequest {
  url?: string;
  title?: string;
  content: string;
}

/** 新建网页素材的结果；`deduped` 表示这个网址之前已经收藏过。 */
export interface CreateWebAssetResponse {
  asset: AssetDTO;
  deduped: boolean;
}

// ============ 网页剪藏（迭代 24） ============

/** 正文里的一张图；`url` 是绝对地址。 */
export interface ClipImageRef {
  url: string;
  alt?: string;
}

/** `POST /api/assets/clips` 请求体。 */
export interface CreateClipRequest {
  url: string;
  title?: string;
  markdown: string;
  images?: ClipImageRef[];
  /** 原站请求头：图片防盗链要用。 */
  cookie?: string;
  user_agent?: string;
}

/** 剪藏结果：除素材外还告诉调用方图片落地了几张。 */
export interface ClipCreateResponse {
  asset: AssetDTO;
  deduped: boolean;
  images_saved: number;
  images_failed: number;
}

/** `POST /api/assets/screenshots` 查询参数。 */
export interface ScreenshotQuery {
  page_url?: string;
  title?: string;
  kind: CaptureKind;
}

/** 截图入库结果。 */
export interface ScreenshotCreateResponse {
  asset: AssetDTO;
  deduped: boolean;
}

// ============ 任务中心（迭代 28 / D-084，收窄为下载/模型/工具） ============

export type TaskSource = "download" | "scan" | "analysis" | "model" | "tool";

/** 归一化状态；`waiting` 覆盖排队与已暂停，细看用 `phase`。 */
export type TaskState = "waiting" | "running" | "failed" | "completed";

export interface TaskItemDTO {
  /** 复合 id：`download:…` / `model:…` / `tool:…`，控制接口直接用它。 */
  id: string;
  library_id?: string;
  source: TaskSource;
  state: TaskState;
  /** queued / preparing / downloading / paused / failed / completed / … */
  phase?: string | null;
  title: string;
  subtitle?: string | null;
  progress?: number | null;
  detail?: string | null;
  error?: string | null;
  cancelable: boolean;
  retryable: boolean;
  pausable?: boolean;
  removable?: boolean;
  started_at?: string | null;
  finished_at?: string | null;
  bytes_downloaded?: number | null;
  bytes_total?: number | null;
  speed_bps?: number | null;
  eta_seconds?: number | null;
  thumbnail_url?: string | null;
  url?: string | null;
  asset_id?: string | null;
  file_path?: string | null;
  engine?: string | null;
  /** 机器可读的引擎代码；新 UI 用它映射本地化名称，`engine` 仅供旧客户端展示。 */
  engine_code?: string | null;
  quality?: string | null;
  duration_ms?: number | null;
}

export interface TaskSummaryDTO {
  running: number;
  waiting: number;
  failed: number;
  completed?: number;
  total_speed_bps?: number;
  items: TaskItemDTO[];
}

// ============ 通知 ============

export type NotificationKind = "scan_failed" | "scan_warning" | "analysis_failed";

export interface NotificationDTO {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  library_id?: string;
  asset_id?: string;
  read: boolean;
  created_at: string;
}

export interface NotificationListDTO {
  unread: number;
  items: NotificationDTO[];
}

// ============ 订阅（Step 4 / 播放列表监听） ============

export type SubscribeKind = "playlist" | "live";

export interface SubscribeTargetDTO {
  id: string;
  kind: SubscribeKind;
  resolver_id: string;
  source_url: string;
  title?: string | null;
  library_id: string;
  enabled: boolean;
  interval_seconds: number;
  /** 直播间录制优先级：越大越优先拿到并发空位（默认 0，播放列表恒为 0） */
  priority: number;
  last_checked_at?: string | null;
  last_error?: string | null;
  consecutive_failures: number;
  total_entries: number;
  queued_entries: number;
  failed_entries: number;
  /** 直播间：最近一次检查确认正在开播 */
  is_live: boolean;
  /** 直播间：当前绑定任务仍在排队或录制 */
  is_recording: boolean;
  /** 直播间：用户对本场主动停止或取消 */
  user_stopped?: boolean;
  /** 直播间：当前活跃场次绑定的任务 id */
  current_task_id?: string | null;
  /** 直播间：当前活跃场次 id */
  current_session_id?: string | null;
  /** 直播间：历史场次总数（含当前） */
  session_count: number;
  created_at: string;
}

export interface LiveSessionDTO {
  id: string;
  watch_target_id: string;
  session_key: string;
  status: "recording" | "ended";
  task_id?: string | null;
  /** 绑定任务的当前状态；任务已删除时为空 */
  task_state?: string | null;
  /** 用户对本场主动停止或取消 */
  user_stopped?: boolean;
  title?: string | null;
  started_at: string;
  ended_at?: string | null;
  last_seen_live_at?: string | null;
}

export interface CreateSubscribeRequest {
  kind: SubscribeKind;
  url: string;
  library_id?: string | null;
  resolver_id?: string | null;
  quality_id?: string | null;
  format_id?: string | null;
  title?: string | null;
  headers: [string, string][];
  interval_seconds?: number | null;
  /** 仅直播间：录制优先级（缺省 0，范围 -100..=100）；播放列表传非 0 会被拒绝 */
  priority?: number | null;
}
