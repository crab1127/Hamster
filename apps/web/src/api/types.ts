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

// ============ 扫描 ============
export type ScanState = "running" | "done" | "failed" | "cancelled";

export interface ScanRequest {
  paths: string[];
  project_id?: string;
}

export interface ScanResponse {
  scan_id: string;
}

export interface ScanStatusResponse {
  scan_id: string;
  scanned: number;
  total: number;
  state: ScanState;
  error?: string;
}

// ============ 标签 ============
export interface TagDTO {
  id: string;
  name: string;
  color: string;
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

// ============ 素材 ============
export interface AssetDTO {
  id: string;
  file_path: string;
  file_name: string;
  extension?: string;
  mime_type?: string;
  file_size?: number;
  width?: number;
  height?: number;
  duration_ms?: number;
  fps?: number;
  color_dominant?: string;
  /** Top 5 调色板，元素是小写 #rrggbb。 */
  color_palette?: string[];
  platform_source?: string;
  /** 用户备注 / 描述。 */
  description?: string;
  usage_status: number;
  tags: TagDTO[];
  projects: string[];
  has_thumbnail: boolean;
  created_at: string;
  updated_at: string;
  /** 软删除时间；回收站列表会带上。 */
  deleted_at?: string;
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

/** GET /api/assets 的查询参数。 */
export interface AssetListQuery {
  page?: number;
  page_size?: number;
  sort?: SortField;
  order?: SortOrder;
  project_id?: string;
}

export interface UpdateAssetRequest {
  usage_status?: number;
  platform_source?: string;
  /** 传空串清空。 */
  description?: string;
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

// ============ 智能集合 ============
export interface FilterCondition {
  query?: string;
  tags?: string[];
  extensions?: string[];
  min_width?: number;
  max_width?: number;
  min_duration_ms?: number;
  max_duration_ms?: number;
  min_file_size?: number;
  max_file_size?: number;
  usage_status?: number;
  platform_source?: string;
  color_dominant?: string;
  /** 绝对路径前缀（与 watch root / 入库 normalize 一致）。 */
  path_prefix?: string;
  /** 缺省 true；false 时只含该目录下直接文件。 */
  include_subfolders?: boolean;
  /** 虚拟文件夹直接成员（不含子夹递归）。 */
  virtual_folder_id?: string;
  /** 自然语言语义检索；与 query 同时存在时服务端优先语义。 */
  semantic_query?: string;
  /** 以库内素材找相似。 */
  similar_to_asset_id?: string;
}

export interface CollectionDTO {
  id: string;
  name: string;
  filter: FilterCondition;
  created_at: string;
  updated_at: string;
}

export interface CreateCollectionRequest {
  name: string;
  filter: FilterCondition;
}

export interface UpdateCollectionRequest {
  name?: string;
  filter?: FilterCondition;
}

// ============ 搜索 ============
export interface SearchRequest extends FilterCondition {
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

/** SSE `watch://changed` 的载荷。 */
export interface WatchChangedPayload {
  path: string;
  kind: "created" | "updated" | "removed";
}

// ============ 虚拟文件夹（迭代 12） ============
export interface VirtualFolderDTO {
  id: string;
  parent_id?: string;
  name: string;
  created_at: string;
  updated_at: string;
  /** 直接成员数（不含子夹递归）。 */
  asset_count: number;
}

export interface VirtualFolderNodeDTO {
  id: string;
  parent_id?: string;
  name: string;
  created_at: string;
  updated_at: string;
  asset_count: number;
  children: VirtualFolderNodeDTO[];
}

export interface CreateVirtualFolderRequest {
  name: string;
  parent_id?: string;
}

export interface UpdateVirtualFolderRequest {
  name?: string;
  /** 省略 = 不改；`null` = 挪到根；字符串 = 新父节点。 */
  parent_id?: string | null;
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
