# HTTP API 概览

**契约唯一来源**：`crates/api-contract`（`paths.rs` + DTO）。  
服务端注册：`apps/server/src/router.rs`、`assets/routes.rs`。  
前端客户端：`apps/web/src/api/`（库相关请求经 `withLibrary()` 加 `/{library_id}` 前缀）。

下文只列分组，不复制字段定义——改接口时改契约三处：`api-contract` → `server` → `web/src/api`。

## 1. 路由前缀

| 形式 | 含义 |
|---|---|
| `/api/...` | 全局接口，或落到**默认库**的库接口 |
| `/{library_id}/api/...` | 明确指定库；中间件剥前缀并注入 `LibraryContext` |
| `/api/health` | 健康检查（全局） |

## 2. 全局组

| 前缀 / 路径 | 能力 |
|---|---|
| `/api/libraries` | 列出、创建/导入、删除登记、设默认库 |
| `/api/libraries/{id}` | `PATCH` 改库名（只改展示名，写回 `library.json` 与注册表）、`DELETE` 移除登记 |
| `/api/libraries/{id}/metadata` | `GET` 元数据清单（标签 / 虚拟夹 / 画板 / 监控根 + 计数），只读不落盘 |
| `/api/libraries/{id}/export` | `POST` 备份库 / 导出元数据，写文件；`kind = metadata / database / all` |
| `/api/models` | 本地模型列表、安装、取消、状态、卸载、偏好 |
| `/api/tools` | ffmpeg / yt-dlp / whisper / aria2 等同理 |
| `/api/collect`、`/search`、`/probe`、`/probe/torrent`、`/tasks` | 采集搜索、纯解析（含种子上传）、任务创建与控制 |
| `/api/tasks` | 任务中心聚合；`/{source}/{id}/cancel|retry` |

## 3. 库内组（可带 library 前缀）

| 前缀 / 路径 | 能力 |
|---|---|
| `/api/assets/scan` | 扫描启动 / 状态 / 取消；`mode=copy/move` 可带 `mirror_folders` 按源目录层级建同名虚拟夹 |
| `/api/scan-filter` | GET/PUT 导入过滤规则 |
| `/api/assets` | 列表、详情、更新、内容流（Range）、缩略图 |
| `/api/assets/batch` | 批量 |
| `/api/assets/duplicates` | 重复分组 |
| `/api/assets/{id}/tags` | 素材标签 |
| `/api/assets/{id}/subtitles` | 字幕列表、按语言、fetch、transcribe |
| `/api/assets/links`、`/texts`、`/clips`、`/screenshots` | 网页素材写入 |
| `/api/import/url` | 远程 URL 落盘入库（扩展图片等） |
| `/api/tags` | 标签 CRUD、合并、关联 |
| `/api/search`、`/api/search/ids` | 全文 + 筛选 + 语义；`result=subtitle_hits` 为字幕句命中（同套 FilterCondition） |
| `/api/watch-roots` | 监控根与子文件夹；根集合始终互不包含：新增父目录会自动吸收已有子根（`replaced`），新增已被覆盖的子目录幂等返回（`already_covered`），新增/替换返回 201、幂等返回 200；父子冲突的 409 `WATCH_ROOT_OVERLAP` 仅保留在重命名接口 |
| `/api/virtual-folders` | 虚拟夹树与成员；`POST /{id}/move` 换父级 / 调同级顺序（`index` 省略 = 末尾） |
| `/api/boards` | 画板及 nodes/edges（含 `shape` 标注节点与自由端点箭头） |
| `/api/assets/{id}/boards` | 反查素材出现在哪些画布的哪些节点（`AssetBoardRefDTO[]`） |
| `/api/trash` | 回收站列表、还原、清空、彻底删除 |
| `/api/events` | SSE 进度与变更 |

## 4. 客户端注意点

- `/api/events` 的 `collect://task-changed` 载荷是 `{ task_id, library_id, state, progress }`；全局通道会收到所有库事件，前端按 `library_id` 过滤。SSE 连接断开时应回落到任务列表轮询。
- 创建任务的 `TaskOptions` 支持 `referer` / `user_agent`，随任务落库；`download_tasks.url_key` 是剥离签名参数后的稳定键，同一库内按它挡重复入队。
- `/api/collect/probe` 的直链结果带 `cached` / `elapsed_ms`，5 分钟内同 URL + 同请求头复用探测结果；`extension` 与文件名后缀优先取响应 `Content-Type`。
- 浏览器扩展与桌面内嵌共用端口探测区间 **18321–18331**（与 `config.rs`、`browser-extension/.../config.ts` 同步）。
- 无库上下文的客户端应使用默认库，或先调 `/api/libraries` 再带前缀。
- 错误体与状态码约定以实现与 `api-contract` 为准；本地阶段 CORS 可为 `*`，远程部署前应收紧。
