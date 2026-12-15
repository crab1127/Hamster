//! 接口路径常量。
//!
//! 服务端注册路由与前端拼 URL 都从这里取值，避免两边各写一份字符串。
//! 路径参数使用 axum 0.8 的 `{name}` 语法；拼具体 URL 时由调用方替换。

pub const API_PREFIX: &str = "/api";
pub const HEALTH_PATH: &str = "/api/health";
pub const EVENTS_PATH: &str = "/api/events";
/// MCP Streamable HTTP 端点（独立部署给远程 Agent；不走库前缀）。
pub const MCP_PATH: &str = "/mcp";

// ============ 物理多库 ============
/// 全局注册表里的全部库（含 `current_id` = 默认采集/落点库）。
pub const LIBRARIES_PATH: &str = "/api/libraries";
/// 移除登记（只移除记录，不删库文件）。
pub const LIBRARY_BY_ID_PATH: &str = "/api/libraries/{id}";
/// 把某个库设为默认库（裸 `/api/...` 的目标）。
pub const LIBRARY_DEFAULT_PATH: &str = "/api/libraries/{id}/default";
/// 备份库 / 导出元数据（写文件，`target_dir` 由桌面对话框选出）。
pub const LIBRARY_EXPORT_PATH: &str = "/api/libraries/{id}/export";
/// 库元数据清单（只读，不落盘），也用于备份对话框展示将要备份的内容。
pub const LIBRARY_METADATA_PATH: &str = "/api/libraries/{id}/metadata";

// ============ 扫描 ============
pub const SCAN_PATH: &str = "/api/assets/scan";
pub const SCAN_STATUS_PATH: &str = "/api/assets/scan/{scan_id}/status";
pub const SCAN_CANCEL_PATH: &str = "/api/assets/scan/{scan_id}/cancel";
/// 导入过滤规则（迭代 34）：GET 读、PUT 写，`.gitignore` 语法。
pub const SCAN_FILTER_PATH: &str = "/api/scan-filter";

// ============ 素材 ============
pub const ASSETS_PATH: &str = "/api/assets";
pub const ASSETS_BATCH_PATH: &str = "/api/assets/batch";
pub const ASSETS_EXPORT_PATH: &str = "/api/assets/export";
pub const ASSETS_DUPLICATES_PATH: &str = "/api/assets/duplicates";
pub const ASSET_BY_ID_PATH: &str = "/api/assets/{id}";
pub const ASSET_RESTORE_PATH: &str = "/api/assets/{id}/restore";
pub const ASSET_THUMBNAIL_PATH: &str = "/api/assets/{id}/thumbnail";
pub const ASSET_TAGS_PATH: &str = "/api/assets/{id}/tags";
pub const ASSET_TAG_BY_ID_PATH: &str = "/api/assets/{id}/tags/{tag_id}";
/// 原始文件字节流，支持 Range（播放器 seek 依赖它）。
pub const ASSET_CONTENT_PATH: &str = "/api/assets/{id}/content";

// ============ 字幕（迭代 21） ============
pub const ASSET_SUBTITLES_PATH: &str = "/api/assets/{id}/subtitles";
/// 取某个语言的字幕片段列表（JSON，播放器自绘浮层用）。
pub const ASSET_SUBTITLE_BY_LANG_PATH: &str = "/api/assets/{id}/subtitles/{lang}";
/// 用 `source_url` 补拉原站字幕（不重新下载视频）。
pub const ASSET_SUBTITLE_FETCH_PATH: &str = "/api/assets/{id}/subtitles/fetch";
/// 本地 whisper 转写：`POST` 启动、`GET` 查状态（迭代 22 / D-069）。
pub const ASSET_SUBTITLE_TRANSCRIBE_PATH: &str = "/api/assets/{id}/subtitles/transcribe";
pub const SUBTITLES_SEARCH_PATH: &str = "/api/subtitles/search";

// ============ 回收站（迭代 11） ============
pub const TRASH_PATH: &str = "/api/trash";
pub const TRASH_EMPTY_PATH: &str = "/api/trash/empty";
pub const TRASH_ITEM_PATH: &str = "/api/trash/{id}";

// ============ 虚拟文件夹（迭代 12） ============
pub const VIRTUAL_FOLDERS_PATH: &str = "/api/virtual-folders";
pub const VIRTUAL_FOLDERS_TREE_PATH: &str = "/api/virtual-folders/tree";
pub const VIRTUAL_FOLDER_BY_ID_PATH: &str = "/api/virtual-folders/{id}";
/// 移动 / 排序：换父级或调整同级顺序（一次操作同时表达两者）。
pub const VIRTUAL_FOLDER_MOVE_PATH: &str = "/api/virtual-folders/{id}/move";
pub const VIRTUAL_FOLDER_MEMBERS_PATH: &str = "/api/virtual-folders/{id}/members";

// ============ 标签 ============
pub const TAGS_PATH: &str = "/api/tags";
pub const TAG_BY_ID_PATH: &str = "/api/tags/{id}";
pub const TAGS_MERGE_PATH: &str = "/api/tags/merge";
pub const TAG_ASSOCIATIONS_PATH: &str = "/api/tags/{id}/associations";

// ============ 画布（MVP，替代智能合集的入口） ============
pub const BOARDS_PATH: &str = "/api/boards";
pub const BOARD_BY_ID_PATH: &str = "/api/boards/{id}";
/// 画布节点：`POST` 新建一个节点、`GET` 读列表。
pub const BOARD_NODES_PATH: &str = "/api/boards/{id}/nodes";
/// 单个节点：`PATCH` 改坐标/尺寸/正文、`DELETE` 删除（连带清它的连线）。
pub const BOARD_NODE_PATH: &str = "/api/boards/{id}/nodes/{node_id}";
/// 从素材批量导入为节点（幂等）。
pub const BOARD_NODES_IMPORT_PATH: &str = "/api/boards/{id}/nodes/import";
pub const BOARD_EDGES_PATH: &str = "/api/boards/{id}/edges";
pub const BOARD_EDGE_BY_ID_PATH: &str = "/api/boards/{id}/edges/{edge_id}";

// ============ 素材采集（迭代 18） ============
// 注意与 `/api/collect*` 区分：这里是「采集」，不是「合集」，也不是「画板」。
pub const COLLECT_PATH: &str = "/api/collect";
pub const COLLECT_SEARCH_PATH: &str = "/api/collect/search";
/// 链接解析（迭代 23 / D-079）：把用户粘贴的地址交给 yt-dlp 探测可用格式。
pub const COLLECT_PROBE_PATH: &str = "/api/collect/probe";
pub const COLLECT_TASKS_PATH: &str = "/api/collect/tasks";
pub const COLLECT_TASK_BY_ID_PATH: &str = "/api/collect/tasks/{id}";
pub const COLLECT_TASK_PAUSE_PATH: &str = "/api/collect/tasks/{id}/pause";
pub const COLLECT_TASK_RESUME_PATH: &str = "/api/collect/tasks/{id}/resume";
pub const COLLECT_TASK_CANCEL_PATH: &str = "/api/collect/tasks/{id}/cancel";
/// 采集页「解析」：直链走 aria2，页面链走 yt-dlp（迭代 30）。
pub const COLLECT_RESOLVE_PATH: &str = "/api/collect/resolve";

// ============ 通用直链下载（迭代 30） ============
pub const DOWNLOADS_PATH: &str = "/api/downloads";

// ============ 远程 URL 导入（迭代 20） ============
pub const IMPORT_URL_PATH: &str = "/api/import/url";

// ============ 网页素材：链接 / 摘录（迭代 23） ============
// 链接与摘录也是素材，挂在 `/api/assets` 下，不另开「收集箱」这一层。
pub const ASSET_LINKS_PATH: &str = "/api/assets/links";
pub const ASSET_TEXTS_PATH: &str = "/api/assets/texts";
/// 网页剪藏：正文 markdown + 图片落地（迭代 24）。
pub const ASSET_CLIPS_PATH: &str = "/api/assets/clips";
/// 网页截图：请求体是 PNG 原始字节，元信息走 query（迭代 25）。
pub const ASSET_SCREENSHOTS_PATH: &str = "/api/assets/screenshots";

// ============ 任务中心（迭代 28 / D-084，后收窄为下载/模型/工具） ============
pub const TASKS_PATH: &str = "/api/tasks";
pub const TASK_CANCEL_PATH: &str = "/api/tasks/{source}/{id}/cancel";
pub const TASK_RETRY_PATH: &str = "/api/tasks/{source}/{id}/retry";
pub const TASK_PAUSE_PATH: &str = "/api/tasks/{source}/{id}/pause";
pub const TASK_RESUME_PATH: &str = "/api/tasks/{source}/{id}/resume";
pub const TASK_REMOVE_PATH: &str = "/api/tasks/{source}/{id}";

// ============ 通知（扫描 / 分析失败等） ============
pub const NOTIFICATIONS_PATH: &str = "/api/notifications";
pub const NOTIFICATIONS_READ_ALL_PATH: &str = "/api/notifications/read-all";
pub const NOTIFICATION_READ_PATH: &str = "/api/notifications/{id}/read";
pub const NOTIFICATION_BY_ID_PATH: &str = "/api/notifications/{id}";

// ============ 搜索 ============
pub const SEARCH_PATH: &str = "/api/search";
pub const SEARCH_IDS_PATH: &str = "/api/search/ids";

// ============ 监控目录（迭代 05） / 文件夹子树（迭代 10） ============
pub const WATCH_ROOTS_PATH: &str = "/api/watch-roots";
pub const WATCH_ROOT_BY_ID_PATH: &str = "/api/watch-roots/{id}";
pub const WATCH_ROOT_SUBFOLDERS_PATH: &str = "/api/watch-roots/{id}/subfolders";

// ============ 本地模型（迭代 13） ============
pub const MODELS_PATH: &str = "/api/models";
pub const MODELS_PREFERENCES_PATH: &str = "/api/models/preferences";
pub const MODEL_BY_ID_PATH: &str = "/api/models/{id}";
pub const MODEL_INSTALL_PATH: &str = "/api/models/{id}/install";
pub const MODEL_CANCEL_PATH: &str = "/api/models/{id}/cancel";
pub const MODEL_STATUS_PATH: &str = "/api/models/{id}/status";

// ============ 应用偏好设置（跨库共享，扁平 KV） ============
/// 全局偏好：`GET` 读全部、`PATCH` 改若干 key。不带库前缀。
pub const SETTINGS_PATH: &str = "/api/settings";

// ============ 外部工具 ffmpeg / yt-dlp（迭代 17） ============
pub const TOOLS_PATH: &str = "/api/tools";
pub const TOOLS_PREFERENCES_PATH: &str = "/api/tools/preferences";
pub const TOOL_BY_ID_PATH: &str = "/api/tools/{id}";
pub const TOOL_STATUS_PATH: &str = "/api/tools/{id}/status";
pub const TOOL_LATEST_PATH: &str = "/api/tools/{id}/latest";
pub const TOOL_INSTALL_PATH: &str = "/api/tools/{id}/install";
pub const TOOL_CANCEL_PATH: &str = "/api/tools/{id}/cancel";
