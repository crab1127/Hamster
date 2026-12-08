# 开发进度

> 更新规则：每轮完成后勾选对应里程碑，并把顶部“当前迭代”改成下一轮。
> 只记状态，不写实现细节；设计与取舍写 [`DECISIONS.md`](./DECISIONS.md)。

**当前迭代**：20、22 已完成；下一轮待定（词级字幕 / 素材级台词 FTS）
**最后更新**：2026-12-06

---

## 总览

| 迭代 | 名称 | 状态 | 完成日期 | 验收人 |
|---|---|---|---|---|
| 01 | 骨架与数据库 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 02 | 扫描、哈希与缩略图 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 03 | 标签、搜索与智能集合 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 04 | 颜色、批量与重复检测 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 05 | 文件夹监控 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 06 | 桌面壳集成 | ✅ 完成 | 2026-12-03 | AI + 待人工 GUI 复验 |
| 07 | 前端素材库 | ✅ 完成 | 2026-12-03 | AI + headless 浏览器实测 |
| 08 | 前端能力补齐与整理效率 | ✅ 完成 | 2026-12-04 | AI + headless 浏览器实测 |
| 09 | IA 改版与导航收敛 | ✅ 完成 | 2026-12-04 | AI + web build |
| 10 | 文件夹一期（物理根） | ✅ 完成 | 2026-12-04 | AI + cargo/web build |
| 11 | 智能合集与回收站 | ✅ 完成 | 2026-12-04 | AI + cargo/web build |
| 12 | 文件夹二期（虚拟文件夹） | ✅ 完成 | 2026-12-04 | AI + cargo/web build |
| 13 | 本地模型管理 | ✅ 完成 | 2026-12-04 | AI + fixture/镜像 URL 验收 |
| 14 | 语义搜索（G2） | ✅ 完成 | 2026-12-05 | AI + headless 浏览器实测 |
| 15 | 素材用户描述 | ✅ 完成 | 2026-12-04 | AI + cargo/tsc |
| 16 | 描述文本 RAG 检索一期 | ✅ 完成 | 2026-12-05 | AI + headless 浏览器实测 |
| 17 | 本地工具安装与更新（ffmpeg / yt-dlp） | ✅ 完成 | 2026-12-05 | AI + 本地镜像 + headless 实测 |
| 18 | 素材采集：yt-dlp 搜索与下载 | ✅ 完成 | 2026-12-06 | AI + headless 实测 + 真下载 |
| 19 | 素材元数据与来源评分 | ✅ 完成 | 2026-12-06 | AI + 真实 ffmpeg 探测 + CDP |
| 20 | 浏览器扩展：侧栏资源嗅探与入库 | ✅ 完成 | 2026-12-06 | 批次 1–6 完成，验收 8 项全覆盖（#2 真 web 5 条、#4 B 站真视频、#8 250 图压测） |
| 21 | 字幕采集、字幕检索与时间点跳转 | ✅ 完成 | 2026-12-06 | AI + 真实 yt-dlp（本地 HLS）+ CDP 14/14 |
| 22 | 本地 ASR 与字幕语义检索 | ✅ 完成 | 2026-12-06 | AI + 真实 whisper.cpp 转写 + CDP 18/18 |

状态：⬜ 未开始 / 🟨 进行中 / ✅ 完成 / ⛔ 阻塞

---

## 迭代 01 — 骨架与数据库

- [x] `0001_init.sql` 落库，重启幂等
- [x] `Db::connect` 具备 WAL / busy_timeout / 写信号量
- [x] `api-contract` DTO 与路径常量齐全
- [x] `apps/web/src/api/types.ts` 同步
- [x] 4.1–4.8 全部路由注册，未实现返回 501
- [x] health 带 DB 检查
- [x] 错误格式 + tracing + TraceLayer 就位
- [x] 验收命令全绿

## 迭代 02 — 扫描、哈希与缩略图

- [x] `fast_hash` / `full_hash` + 单测
- [x] 扫描：路径优先去重、唯一冲突处理、进度、取消
- [x] 任务队列：续跑、重试终态、在途上限
- [x] 缩略图：图片 / 视频 / 音频 / 占位，三档落库
- [x] `GET /api/assets` / `:id` / `:id/thumbnail`
- [x] SSE 四类事件
- [x] 100 文件验收通过（总数、去重、缩略图）
- [x] 重启恢复（`running` 残留 → `attempts+1` 回队列）

## 迭代 03 — 标签、搜索与智能集合

- [x] FTS 净化 + 单测（`utils/sanitize.rs`）
- [x] `reindex_asset` / `reindex_all` / 启动回填与全部调用时机
- [x] 标签 CRUD、打标/移除、重名 409、改名重建索引
- [x] `/api/search` 多条件 + 分页 + 排序白名单（含空 body）
- [x] 智能集合 CRUD + 动态聚合
- [x] 素材 PATCH / 软删 / 可选删文件
- [x] 中文前缀搜索验收通过（`美食视频.png` 命中、`我的美食.png` 不命中）

## 迭代 04 — 颜色、批量与重复检测

- [x] 颜色提取 + 调色板 + 存量回填（`assets/color.rs`、`JOB_COLOR`、启动补 1000 条）
- [x] 批量打标 / 移除 / 更新 / 删除（`assets/batch.rs`，单事务、上限 500、提交后统一 reindex）
- [x] 重复分组接口（`assets/duplicate.rs`，按 `full_hash` 分组，单组最多 10 条）
- [x] 音频/视频缩略图回归（mp3 波形、mp4 首帧，三档 WebP 均非空）
- [x] 契约同步（Batch / Duplicate DTO + `AssetDTO.color_palette`）

## 迭代 05 — 文件夹监控

- [x] `0002_watch_roots.sql`（`path` 唯一，`recursive` 默认 1）
- [x] watch roots CRUD（`assets/watcher.rs` + 3 条路由，400/409/204 语义齐全）
- [x] 事件去抖（2s 静默 / 5s 强制 flush）+ 稳定性检查（500ms 两次快照）
- [x] 增/改/删增量同步（复用 `scanner::process_file`，删除走 `soft_delete_by_path`）
- [x] 重启恢复监控（启动读 `watch_roots` 自动挂载）
- [x] 自激与半文件防护（data_dir 双重拦截、20MB 分块写入期间不入库）
- [x] `watch://changed` SSE 事件 + 前端类型镜像

## 迭代 06 — 桌面壳集成

- [x] dialog / notification 插件与权限
- [x] `pick_assets` / `reveal_path` / `notify` 命令（4 条单测）
- [x] 托盘三项菜单
- [x] 前端最小“添加素材”入口 + 进度
- [x] 退出无残留进程
- [ ] 人工 GUI 复验（对话框 / 托盘 / 通知）

## 迭代 07 — 前端素材库

**第 1 批：API 地基**
- [x] `ApiError { status, code, details }` + `ErrorResponse` 解析 + 204 空 body
- [x] `apiFetch` 支持 `query` 自动拼串
- [x] `api/assets.ts`：assets / tags / collections / search / system 五组封装 + `thumbnailUrl`
- [x] `api/useApiBaseUrl.ts`（缩略图用）
- [x] `features/assets/hooks.ts`：`queryKeys` / `useAssets`（无限列表）/ `useAsset`

**第 2 批：两栏骨架 + 网格**
- [x] 两栏布局：左侧固定菜单（全部素材 / 未使用 / 智能集合占位）+ 右侧内容区
- [x] 虚拟滚动网格（ResizeObserver 算列数、固定行高、`overscan=3`）
- [x] 卡片：缩略图 / 2 行文件名 / 格式+大小 / 时长角标 / 选中态 / 占位图标
- [x] 首屏骨架、空库空态、加载失败重试、底部加载进度
- [x] 多选：单选、Ctrl/Cmd 切换、Shift 区间、全选已加载、Esc/Ctrl+A
- [x] 选择条（已选 N 项 + 清空，批量操作占位）

**第 3 批：搜索 / 筛选 / 集合**
- [x] `SearchBar`（300ms 防抖、回车立即搜、清空恢复）
- [x] `FilterPanel`（类型 / 宽度 / 时长 / 大小 / 状态 / 来源 / 标签 / 颜色 + 角标 + 重置）
- [x] `FilterChips`（单条条件可删 + 清空全部）
- [x] 筛选状态与 URL 双向同步（`replaceState`，刷新与复制链接都能还原）
- [x] 集合侧栏：固定视图 + 保存当前筛选 + 重命名 + 删除（AlertDialog）
- [x] 排序下拉（最近导入 / 最早导入 / 名称 / 大小 / 时长）
- [x] 修复路由重定向丢 query（`?q=` 被 `/index` 吃掉）

**第 4 批：操作 + 实时**
- [x] 详情抽屉（大图 / 元数据 / 标签增删 / 状态来源 / 定位文件 / ←→）
- [x] 批量操作（打标 / 移标 / 状态 / 删除，>500 分批 + toast）
- [x] 标签管理对话框（新建 / 改名 / 改色 / 删除）
- [x] `useLiveEvents`（analysis/watch → 500ms 合并失效；断线提示）
- [x] 扫描状态提到布局层（`ScanProvider` + `ScanToast`）

**第 5 批：布局与路由**
- [x] `pages/library/_layout.tsx` 两栏壳
- [x] 每个菜单一个路由：`/library/index`、`/library/unused`、`/library/used`、`/library/collections/:id`
- [x] `routeGenerator` 支持最近祖先布局 + 相对路径 + 跳过动态默认页
- [x] `/index` 保留为兼容跳转

## 迭代 08 — 前端能力补齐与整理效率

**第 1 批：重复检测页**
- [x] `pages/library/duplicates.tsx` + 侧栏入口（独立路由）
- [x] 分组摘要（组数 / 可节省空间 / full_hash 短串 / 单项大小 / 文件数）
- [x] 每组预选第一条为保留项，可改选；其余走批量删除
- [x] 删除二次确认：默认只从库移除，勾“同时删磁盘文件”才传 `delete_file: true`
- [x] 删除后失效 `["assets"]` + 重复 query，分页按钮、空态与 >10 条提示

**第 2 批：监控目录页**
- [x] `pages/library/watch-roots.tsx` + 侧栏入口（独立路由）
- [x] `watchRootsApi` 封装（list / create / remove）+ `useWatchRoots`
- [x] 列表（路径 / 递归徽标 / 创建时间）+ 浏览器手输路径 + 桌面原生选目录
- [x] 错误码映射（`INVALID_PATH` 显示后端 message、`DUPLICATE_WATCH_ROOT` → “该目录已在监控中”）
- [x] 删除二次确认（只停监控，不动素材与文件）+ 失效 `["watch-roots"]`

**第 3 批：列表视图 + 按筛选全选**
- [x] `AssetList.tsx`：固定行高 52 / overscan=5 / 虚拟滚动 / 固定 10 列
- [x] 网格/列表切换按钮，URL `view=list`（grid 省略），深链可还原；选择跨视图保留
- [x] 工具条“选择全部结果（N）”+ 二次确认 + `POST /api/search/ids` 取全量 id
- [x] `chunkIds` 公共分批 helper，全选结果走 500 分批批量（SelectionBar 复用）
- [x] 契约同步：`SEARCH_IDS_PATH` / `SearchIdsResponse`（Rust + TS 镜像）
- [x] 服务端 `run_search_ids` / `execute_search_ids` 复用 `push_where`，空 body 兼容 + 非法筛选 400

**验收**
- [x] `cargo check` / `cargo test`（145 passed）/ `cargo clippy`（0 warning）/ `cargo fmt`
- [x] `pnpm --filter web build` + `lint`（0 error，4 既有 warning）
- [x] headless Chrome + CDP 实测 15 项：重复页 4/4、监控页 4/4、列表与全选 4/4、ids 接口 3 项 API 断言

## 迭代 09 — IA 改版与导航收敛

> 计划：[`iterations/09-F1-IA改版与导航收敛.md`](./iterations/09-F1-IA改版与导航收敛.md) · 形态：[`desgin/ui与功能.md`](./desgin/ui与功能.md)

- [x] 路由与兼容重定向（`/unused` `/used` → `/index`；`/duplicates` → `/settings#duplicates`；`/watch-roots` `/folders/:id` → `/folders`）
- [x] 侧栏定稿：全部 / 标签 / 采集 / 回收站 → 文件夹壳 → 智能合集 → 设置
- [x] 采集 / 回收站 / 文件夹占位页；设置页内嵌重复检测（`DuplicatesView embedded`）
- [x] `defaultPage.index` 纠正为 `/index`；`pnpm --filter web build` 通过

## 迭代 10 — 文件夹一期

> 计划：[`iterations/10-F2-文件夹一期.md`](./iterations/10-F2-文件夹一期.md)

- [x] `path_prefix` / `include_subfolders` 契约 + search/ids WHERE + 单测
- [x] `GET /api/watch-roots/{id}/subfolders` 子目录聚合
- [x] FolderTree：添加/移除/刷新/懒展开；添加后扫描
- [x] `/folders` 引导页 + `/folders/:id?sub=` 接 LibraryView；面包屑与「含子文件夹」

## 迭代 11 — 智能合集与回收站

> 计划：[`iterations/11-F3-智能合集与回收站.md`](./iterations/11-F3-智能合集与回收站.md)

- [x] `CollectionRuleBar`：规则摘要 + 编辑规则（PATCH filter）+ AI 占位
- [x] 回收站 API：`GET /api/trash`、`POST /api/assets/{id}/restore`、`DELETE /api/trash/{id}`、`POST /api/trash/empty`
- [x] `/trash` 页：还原 / 彻底删除 / 清空；路径冲突提示 `ASSET_PATH_CONFLICT`

## 迭代 12 — 文件夹二期（虚拟文件夹）

> 计划：[`iterations/12-F4-文件夹二期-虚拟文件夹.md`](./iterations/12-F4-文件夹二期-虚拟文件夹.md)

- [x] D-055 + `0003_virtual_folders.sql` + `/api/virtual-folders*` + search `virtual_folder_id`
- [x] 侧栏物理/虚拟合并；`/folders/v/:id`；拖拽与批量加入/移出

## 迭代 13 — 本地模型管理（G1）

> 计划：[`iterations/13-G1-本地模型管理.md`](./iterations/13-G1-本地模型管理.md)

- [x] D-056 + `crates/model-runtime`（catalog / 下载 / 校验；fixture 单测）
- [x] `/api/models*` + 设置页「模型管理」（官方/国内源）
- [x] 内置清单真实 sha256（Xenova ONNX + Qwen2.5-0.5B GGUF）；apiFetch 兼容 202 空 body

## 迭代 14 — 语义搜索（G2）

> 计划：[`iterations/14-G2-语义搜索.md`](./iterations/14-G2-语义搜索.md)  
> 报告：[`reports/2026-12-05-迭代14G2-验收与相似度分数.md`](./reports/2026-12-05-迭代14G2-验收与相似度分数.md)

- [x] ClipEncoder（ort）+ embed 任务 / `asset_embeddings`
- [x] `semantic_query` / 以图相似 + 工具栏
- [x] `AssetDTO.score` 相似度分数（后端回填 + 网格徽标 / 列表列 + 语义模式锁「按相似度」）
- [x] 回填只挡 `pending/running` 任务（修：模型后装时 done+skipped 任务永久挡住补向量）
- [x] 端到端验收：装 CLIP（镜像）→ 新图自动出向量 → 中文语义搜 / 以图找相似 / 分数单调 → headless 前端 17 项断言

## 迭代 15 — 素材用户描述

> 计划：[`iterations/15-素材描述.md`](./iterations/15-素材描述.md)

- [x] `description` 字段 + PATCH 清空
- [x] FTS `description` 列 + 改描述同步 reindex
- [x] 详情抽屉文本框（失焦提交）
- [x] `cargo check -p server` / web `tsc` 通过

## 迭代 16 — 描述文本 RAG 检索（一期）

> 计划：[`iterations/16-G4-描述文本RAG检索.md`](./iterations/16-G4-描述文本RAG检索.md) · ADR：D-059

- [x] 文档 + D-059
- [x] `embedding_text` role + 中文文本 embedding + `TextEncoder`
- [x] `embed_text` 任务 / description 变更入队 / 启动回填 / 清空删向量
- [x] `semantic_engine` 路由 + 契约双端同步
- [x] 引擎切换 UI（视觉 / 描述）+ `MODEL_NOT_READY` 可读提示
- [x] 前端引擎切换 + URL `engine=text`
- [x] cargo test / clippy / web build + 文本召回验收

## 迭代 17 — 本地工具安装与更新

> 计划：[`iterations/17-本地工具安装与更新.md`](./iterations/17-本地工具安装与更新.md) · ADR：D-060  
> 报告：[`reports/2026-12-05-迭代17-外部工具安装与更新验证.md`](./reports/2026-12-05-迭代17-外部工具安装与更新验证.md)

- [x] 文档 + D-060 + 契约（`/api/tools*`）
- [x] `model-runtime/tool`：版本探测 / 最新版查询 / 下载解压 / 版本指针
- [x] 服务端路由 + ffmpeg 解析接入（装完即生效，不再启动期缓存）
- [x] 设置页「外部工具」区块（状态 / 进度 / 安装 / 更新 / 删除 / 加速前缀）
- [x] 端到端：本地镜像驱动真下载链路 + 校验拦截 + 取消 + 缩略图回归 + headless 16 项断言

---

## 阻塞记录

| 日期 | 迭代 | 问题 | 处理 |
|---|---|---|---|
| | | | |

## 迭代 18 — 素材采集：yt-dlp 搜索与下载

- [x] 契约：`/api/collect*` 路径 + `Collect*` / `DownloadTask*` DTO
- [x] `model-runtime/ytdlp`：搜索与下载参数构建、进度/完成/错误行解析（11 条单测）
- [x] `0006_download_tasks.sql` + 任务状态机（claim 原子化、重启回收成 paused）
- [x] 搜索接口：B 站 412 绕行（Referer + UA）、5 分钟缓存、条数上限 20
- [x] 下载执行器：进程树杀、进度内存态 + 2s 节流落库、完成后 `scanner::process_file` 入库
- [x] 暂停 / 继续 / 取消 / 删除；`.part` 保留与清理
- [x] 前端 `/collect` 从占位页改为可用页（搜索 / 直链 / 画质 / 任务操作）
- [x] 并发上限 2；第 3 个任务排队
- [x] 端到端：CDP 23/23，重启恢复实测，缩略图回归

---

## 浏览器扩展 — 开发环境

> ADR：[D-063](./DECISIONS.md) · 说明：[`apps/browser-extension/README.md`](../apps/browser-extension/README.md)（迭代文档待补）

- [x] 从 create-vite 模板改造成 MV3 扩展：清掉模板入口，manifest 收进 `manifest.config.ts`
- [x] CRXJS 3 + Vite 8 打通，`popup` / `background` / `content` 三入口 `pnpm dev:ext` 与 `pnpm build:ext` 均可用
- [x] `src/shared`：运行时地址、消息协议（`mediaforge:` 前缀）、探活请求
- [x] dev server 固定 `127.0.0.1:5174`；`host_permissions` 由 `VITE_API_BASE_URL` / `VITE_WEB_BASE_URL` 编译期推导
- [x] popup 用 Tailwind 4 + `@hdm/ui`，React Compiler 与 `apps/web` 一致；`oxlint` 0 warning
- [x] headless Edge 端到端：popup 渲染 / 探活服务端（版本号回显）/ 内容脚本消息（3 图 1 视频）PASS
- [ ] 业务功能：把页面图片/视频收进素材库（需要服务端新接口）
- [ ] 打包 zip 与商店分发

---

## 迭代 21 — 字幕采集、字幕检索与时间点跳转

> 计划：[`iterations/21-字幕采集与检索.md`](./iterations/21-字幕采集与检索.md) · ADR：D-067 · 报告：[`reports/2026-12-06-迭代21-字幕采集与检索验证.md`](./reports/2026-12-06-迭代21-字幕采集与检索验证.md)
> 定位：下载的视频自动带字幕；按台词搜到视频并跳到那句台词；详情面板能真正播放

- [x] 契约：`ASSET_CONTENT_PATH` / `ASSET_SUBTITLES_PATH` / `ASSET_SUBTITLE_BY_LANG_PATH` / `ASSET_SUBTITLE_FETCH_PATH` / `SUBTITLES_SEARCH_PATH` + `Subtitle*` DTO
- [x] `assets/content.rs`：手写单段 Range（`a-b` / `a-` / `-n`）、206 + `Content-Range`、ETag/304、越界 416、流式写出不读全量；11 条单测
- [x] `0008_subtitles.sql`：`asset_subtitles`（UNIQUE 语言）/ `subtitle_segments`（`start_ms` 索引）/ `subtitle_segments_fts`（`tokenize='trigram'`）
- [x] `assets/subtitle.rs`：VTT/SRT 解析、清洗归一（去标签/实体/纯标点、重复行合并、重叠抬升、非法时长兜底）、落盘 `subtitles/{asset_id}.{lang}.vtt`、入库、索引先删后插；31 条单测
- [x] 采集侧：`download_args` 加字幕参数（`--write-subs` / `--write-auto-subs` / `--sub-langs` / `--convert-subs`），字幕暂存目录 → 完成后 ingest 首选语言
- [x] 手动补拉：`POST /api/assets/{id}/subtitles/fetch`（`created` / `none` / `exists` / 无来源 409 / 缺工具 409）
- [x] 检索：`POST /api/subtitles/search`，全部词 ≥3 字符走 trigram MATCH，否则整句退 `LIKE` 兜底；命中拼前后各 1 条上下文
- [x] 软删/硬删同时摘字幕 FTS + 片段 + 轨，并删 `.vtt`；还原不恢复字幕（设计）
- [x] 前端：`AssetPlayer`（`<video>`/`<audio>` + 自绘字幕浮层 + `seek` 请求）、`SubtitleHits`（延迟检索 + 点击跳转）、详情面板字幕行与「获取字幕」
- [x] 端到端：本地 HLS 走真实 yt-dlp（`subtitles/{id}.und.vtt` 落盘、2 条片段、`downloads/` 无残留）+ 无字幕视频仍成功
- [x] CDP 14/14：命中区渲染 / 点开抽屉 / 打开即 `currentTime=0.547`（对应 `start_ms=547`）/ 浮层跟随播放
- [x] 门禁：cargo test 4 / 34 / 254 全绿，clippy 0 warning，web build 通过，lint 0 error（8 条既有 warning）
- [ ] 未做（明确记录）：B 站登录态拉 CC 字幕（需 cookie，涉及读浏览器数据，单独设计）；英文语料命中用例

---

## 迭代 20 — 浏览器扩展：侧栏资源嗅探与入库

> 计划：[`iterations/20-浏览器扩展-侧栏嗅探与入库.md`](./iterations/20-浏览器扩展-侧栏嗅探与入库.md) · ADR：D-064（定位）、D-065（导入接口细节）、D-066（端口区间与探测）、D-068（侧栏与 DOM 嗅探）、D-070（网络嗅探与三路合并）、D-071（入库两路）
> 定位：扩展只做「采集入口」，不复制素材库；侧栏为主入口，右键 + popup 为辅

- [x] 契约：`IMPORT_URL_PATH` + `ImportUrlRequest/Response`；`ErrorResponse` 复用
- [x] `assets/import.rs`：URL 校验（http/https、私网拒绝、重定向逐跳校验）、带 Referer/UA 下载、落 `imports/{yyyymm}/`、`scanner::process_file` 入库、`source_url` 回填、按 `source_url` + `fast_hash` 去重
- [x] 错误码：`INVALID_URL` / `UNSUPPORTED_TYPE` / `FETCH_FAILED`（超限复用 `FILE_TOO_LARGE`）
- [x] 验证：11 项单测 + HTTP 层错误码单测；真实服务端导入公网图片 201、重复导入 `deduped=true`、缩略图/主色/来源就绪
- [x] `ServerConfig::embedded()` 改固定区间 3000–3010（`port_attempts` / `port_candidates()` / validate 后立刻绑端口）；`from_env()` 保持只试 `HDM_SERVER_PORT`
- [x] 扩展端口发现：`API_CANDIDATES`（显式本机地址优先 + 3000–3010）+ 并行探测（1.5s/个、必须带 `version`）+ `chrome.storage` 记忆 + `force` 重扫；`host_permissions` 覆盖整段（12 条）；popup 显示实际地址 / 「已探测端口 x–y」
- [x] 验证：3 项端口单测（区间、跳过占用、单端口占用报 `AddrInUse`）+ 端到端（测试区间 3040–3050：连 3045 → 换到 3050 后点「重新检测」自动跟随）+ 生产包连上真实运行的 3000（v0.1.0）
- [x] 侧栏骨架：`side_panel.default_path` + `sidePanel` 权限、目标标签页解析（`windows.getCurrent` → `tabs.query`）、`tabs.onActivated/onUpdated` 跟随、连接横幅 / 空态 / 错态、popup「打开侧栏」入口
- [x] DOM 嗅探：`content/sniff.ts`（img 的 srcset/picture/原图链接/data-src、video 的 src/source/poster、audio）、按 `kind|url` 去重、600 条上限、内联流与不可入库格式计数
- [x] 列表与筛选：缩略图 / 类型 / 尺寸 / 域名、图片·视频·音频分类计数、「隐藏小图（<64px）」、60 条分页
- [x] 验证：headless Edge 端到端（测试区间 3060–3070、假服务端 3065）7 条素材、srcset 取 1600w、外链原图、懒加载、小图过滤 4 条、类型筛选 5/1/1、切换标签页归零、`chrome.sidePanel.getOptions` 已注册
- [x] 网络嗅探：`webRequest` 权限 + `background/network.ts`（`onHeadersReceived` 只观察、2xx/304 + 类型过滤、`content-type`→`details.type`→后缀判型、HLS 分片只计数、内存 Map + `storage.session` 镜像、导航/关页清理）— **D-074 修订**：`frameId===0` 只对 image 生效、206 读 `content-range`、记录带 `pageUrl`、新增 `content/collector.ts` 持续上报与侧栏 2s 轮询
- [x] 三路合并：`shared/merge.ts`（`kind|规范化 URL` 去重，`dom > network > performance`，体积只沿用高优先级来源）+ `content/sniff.ts` 收 `performance` 资源条目（首屏兜底）
- [x] 侧栏：排序下拉（页面顺序/按大小/按尺寸）+「网络 / 性能」来源徽标 + 底部「额外发现 N 条 · 已忽略 N 个流分片」；`shared/keepalive.ts` 侧栏打开期间保活 worker（关闭即断开）
- [x] 验证：headless Edge 端到端（测试区间 3060–3070）首屏 6 条 → 唤醒 worker 后新请求 → 9 条；无扩展名 CDN 图靠 `content-type` 认出并显示 200 KB；4MB 图按大小第一、800×600 按尺寸第一；流分片只计数；切页后记录清空
- [x] 入库两路：图片 `POST /api/import/url`（并发 3 队列 + 单条状态机 `done/deduped/error`）、音视频 / 整页 `POST /api/collect/tasks` + 2s 轮询进度；所有 HTTP 只在 service worker 发（`background/api.ts`）
- [x] 错误码翻译（`shared/errors.ts`）、右键菜单 4 项（`background/context-menu.ts` + `contextMenus` 权限）、最近入库 storage + toolbar 徽标、popup「最近入库」与采集进度、侧栏「全选 / 入库选中 / 采集本页」操作条与逐行状态徽标
- [x] 验证：headless Edge 端到端（测试区间 3060–3070、假服务端 3065）30 项全 PASS——5 个 import 请求带 referer/file_name、并发峰值实测 3、3 已入库/1 已存在/1 失败且中文原因、已完成不重发只重试失败项、采集本页用页面地址建任务并轮询到完成、右键 4 项注册、360px 窄侧栏无溢出
- [x] 验收 #2（真实链路）：独立数据目录 + 3065 真服务端 + 5 张公网图 + web 构建指向 3065，headless Edge 24 项 PASS——库内 5 条、5 条 `source_url` 对应原图、缩略图与主色异步结算完成后就绪、缩略图接口 200、web 端 5 张卡片缩略图全部真实解码；picsum 302 后的 CDN 直链被内容哈希判重（「已存在」），库内仍 5 条
- [x] 验收 #4（真实链路）：真 B 站视频页 `BV1fp9dBpEwy` → 侧栏「采集本页」→ PATH 里的 yt-dlp 真下载，任务 `completed`/进度 1，popup 与侧栏显示「完成」；库内 `BV1fp9dBpEwy.mp4` 1.37 MB / 36.69s，`platform_source=哔哩哔哩`、缩略图就绪、web 可见（17 项 PASS）
- [x] 验收 #8（压测）：250 图页面侧栏 444ms 嗅探完；DOM 恒定 60 行、40 步滚动 2ms、全选覆盖 250 条、两次展开到 120/180 行勾选不变（13 项 PASS）
- [x] 修复 B 站首页封面漏识别（D-072）：`<picture>` 的 AVIF 只做预览、入库回退 WebP/JPEG；图片后缀正则放行 `jpg@672w_378h_1c_!web-home-common-cover` 这类 `@...` 尾缀；真 B 站首页侧栏 3 条 → 36 条，入库地址全为可解码格式（typecheck / lint / 真链路 PASS）
- [x] 请求头透传（D-073）：`onSendHeaders` + `extraHeaders` 抓取 `referer/cookie/user-agent`，只在 SW 内存暂存、5 分钟过期；按 `thumbnailUrl` 找到浏览器实际请求的 AVIF 地址取头；契约新增可选 `cookie/user_agent`，服务端校验后逐跳使用、跨站重定向丢弃；防盗链真链路 5 项 PASS（12 单测 / clippy 0 warning）
- [x] 入口收敛（D-075）：去掉 `default_popup`，`sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` 挂在 worker 顶层 + `onInstalled` + `onStartup`，点图标直接开侧栏；删除 `src/popup/` 与只服务它的 `pageMedia` 协议；「最近入库」记录保留，改由侧栏打开时消费并清角标（真机 6/6 PASS，D-074 三组回归 10/10 + 7/7 + 2/2）
- [x] 侧栏卡死修复（D-076）：`sendMessage` 无回包时 Chrome 返回 `undefined`，原实现直接当 DTO 用 → `.then` 抛 `TypeError`、`setSnapshot` 从未执行，骨架屏永久显示；`shared/client.ts` 新增 `isReply()` 校验 + 2.5s `withTimeout`，`Promise.all` 补 `.catch`，错误态加「刷新页面」（重载页面自动重嗅探）。单元 11/11、UI 6/6（安装前打开的页面 → 错误提示 → 刷新恢复出条目），D-074 回归 10/10 + 7/7 + 2/2
- [x] 骨架屏寿命（D-077）：扩展重载后留下孤儿面板时 `chrome.windows.getCurrent()` / `chrome.tabs.query()` 不回包，`sync()` 卡死 → `tab` 恒 null、骨架屏永不结束且无错可看。`resolveTargetTab()` 加 1.5s 截止并返回 `timeout` 原因，UI 给「重新载入侧栏」；App 加 6s 看门狗把死等转成带 `tabId` 的失败态；失败时 `console.warn` 打原因。另查明 12:30 的 `dist` 被 `pnpm dev:ext` 改成 CRXJS dev 产物（面板只是依赖 5174 的加载页），交付统一用 `vite build` 的生产构建。单测 7/7、孤儿面板 UI 5/5（1637ms 出提示），Chrome 158 + Edge 155 双回归正常

## 迭代 19 — 媒体元数据、来源地址与评分

- [x] `0007_asset_source_rating.sql`：`source_url` / `rating` + 条件索引
- [x] `assets/probe.rs`：`ffmpeg -i` 解析（时长/宽高/帧率/采样率/声道、旋转、attached_pic 跳过），8 条单测
- [x] 探测挂在 `thumbnail` 任务上；失败不判任务失败
- [x] 启动回填：视频/音频 `duration_ms IS NULL` 重新入队，`failed` 允许重试、`done` 不算豁免
- [x] 采集入库回填 `source_url` 与 `platform_source`（只在为空时写）
- [x] 评分 1–5 / 0 清除 / 非法值 400；`source_url` 只认 http(s)
- [x] 详情面板：`采样率` 行、`评分` 星标、「来源链接」输入 + 外链按钮
- [x] 端到端：3 个历史 mp4 回填成功，新下载带来源，CDP 15/15

## 迭代 22 — 本地 ASR 与字幕语义检索

- [x] 契约：`SubtitleSearchRequest.semantic` / `SubtitleHitDTO.score` / `semantic_engine = subtitle` / `TranscribeStartResponse` / `TranscribeStatusDTO`；`types.ts` 手写镜像
- [x] 工具层：`ToolId::Whisper`（最近 15 个 release 挑带 `whisper-bin-x64.zip` 的、`extract_bundle` 整包平铺 exe + DLL、digest 校验）+ `ModelRole::AsrWhisper` / `whisper-small-q5_1` 进 catalog；`EnabledModelDir` 新增 `enabled_file` / `is_role_enabled`
- [x] 转写任务：`JOB_TRANSCRIBE`（优先级 6、并发 1）+ ffmpeg 抽 16k 单声道 + whisper-cli `-l auto` 抓语言 + `ingest_file(source="asr")`；`POST/GET /api/assets/{id}/subtitles/transcribe`；启动时清 `tmp/asr`
- [x] `0009_subtitle_windows.sql` + 窗口合并（≤12s / ≤120 字）+ `JOB_EMBED_SUBTITLE` + 字幕语义检索 + `/api/search engine=subtitle`（按 asset 取 max）
- [x] 前端：详情面板「本地转写」+ 状态轮询 + 缺依赖提示；命中区字面/语义切换 + 分数；语义引擎组加「台词」
- [x] 软删 / 硬删清 `subtitle_windows`；字幕变更自动入队窗口编码；`Db::write` 不重入
- [x] 静音保护：`wav_is_silent_sync` 扫 PCM 峰值，纯静音 `skipped=silent_audio`，不写幻觉字幕（D-069 第 13 条）
- [x] 端到端：真实安装 whisper 1.9.6 / ggml-small-q5_1；11s 视频 16s 转写完成；字面 6 组 + 语义 5 组 + 引擎对照；缺依赖 / 503 / 静音 / 软删 / 重启幂等全验
- [x] CDP 18/18（含「字面 0 条 → 点语义命中 0.665」「点本地转写走完整状态机」「台词引擎选中」）
- [x] 门禁：`cargo test` 4 / 41 / 265、clippy 0 warning、web build、lint 0 error；验证报告 `docs/reports/2026-12-06-迭代22-本地ASR与字幕语义检索验证.md`
- [ ] 明确未做：`assets_fts.transcript` 未灌台词文本、跨语言检索、词级时间戳、说话人分离、GPU 包、校正 UI、B 站登录态 CC 字幕

## 迭代 23 — 浏览器扩展：链接解析与嗅探增强

- [x] 任务书 `docs/iterations/23-浏览器扩展-链接解析与嗅探增强.md` + ADR D-078（嗅探补漏）/ D-079（probe 走服务端）/ D-080（卡片网格与筛选）
- [x] 契约：`COLLECT_PROBE_PATH` / `ProbeKind` / `ProbeRoute` / `ProbeFormatDTO` / `ProbeRequest` / `ProbeResultDTO`；`CreateDownloadRequest.format_id`；`0010_download_task_format.sql`
- [x] model-runtime：`probe_args`（`-J --no-playlist --skip-download`）/ `parse_probe_json` / `validate_format_id`；`download_args` 支持选择器 `{id}/bv*+ba/b` 兜底；4 条新单测
- [x] server：`assets/collect/probe.rs`（图片分流 / 超时 30s / provider 归一 / 5 条单测）+ `CollectService::probe` 5 分钟缓存 + `do_probe` handler（请求头洗 CR/LF）+ SSRF 复用 `ensure_public_url`
- [x] 扩展嗅探补漏：`pageUrl` 按条目过滤（SPA 不再整表清空）、补 `onResponseStarted`、Shadow DOM 递归、AVIF/HEIC 可列不可入库、`.ts` 需先见清单
- [x] 侧栏 UI：卡片网格（`minmax(140px,1fr)`）+ 尺寸回填（`naturalWidth` / `videoWidth`）+ 平铺筛选条（类型/分辨率/大小/格式/方向/排序）
- [x] 侧栏链接解析面板：粘贴 / 拖拽 / 解析本页 → 格式列表 → 带 `format_id` 建任务；图片直链走 import
- [x] 门禁：`cargo test` 19（model-runtime ytdlp）/ 271（server lib）；扩展 `typecheck` + `lint` 0 warning + `build` 通过
- [x] 端到端：隔离服务端 3077 curl 冒烟（图片 route=import + 缓存命中、私网/`file:` 拒绝、坏 JSON 400、`--exec=calc` 400、`137+ba` 真下载完成）；侧栏 CDP 实测 6 卡 / 1080p 与 720p 筛出条数正确 / 320–640px 列数 2-2-3-4 且无横向溢出
- [ ] 明确未做：播放列表批量解析、按站点记忆上次画质、CSS 背景图嗅探、AVIF 转码入库
- [x] 解析面板补两处（D-081）：`ProbePanel` 结果改**累积历史**（`url` 主键、最新在前、上限 12、同地址刷新置顶、每条独立 `selector`），状态提到模块级 `useSyncExternalStore`（切走再切回不丢）；「解析本页」从 ghost 小按钮改成第一排 secondary 按钮（当前页拖不进来，必须有显式入口）
- [x] 实测：CDP 连续解析「本页 + 图片 A + 图片 B」三条同时在场、最新在前；重复解析 A 条数仍 3 且置顶；切到嗅探再切回仍 3 条
# 开发进度

> 更新规则：每轮完成后勾选对应里程碑，并把顶部“当前迭代”改成下一轮。
> 只记状态，不写实现细节；设计与取舍写 [`DECISIONS.md`](./DECISIONS.md)。

**当前迭代**：24 已完成；下一轮待定（整页/区域截图）
**最后更新**：2026-12-07

---

## 总览

| 迭代 | 名称 | 状态 | 完成日期 | 验收人 |
|---|---|---|---|---|
| 01 | 骨架与数据库 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 02 | 扫描、哈希与缩略图 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 03 | 标签、搜索与智能集合 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 04 | 颜色、批量与重复检测 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 05 | 文件夹监控 | ✅ 完成 | 2026-12-03 | AI + 本地验收 |
| 06 | 桌面壳集成 | ✅ 完成 | 2026-12-03 | AI + 待人工 GUI 复验 |
| 07 | 前端素材库 | ✅ 完成 | 2026-12-03 | AI + headless 浏览器实测 |
| 08 | 前端能力补齐与整理效率 | ✅ 完成 | 2026-12-04 | AI + headless 浏览器实测 |
| 09 | IA 改版与导航收敛 | ✅ 完成 | 2026-12-04 | AI + web build |
| 10 | 文件夹一期（物理根） | ✅ 完成 | 2026-12-04 | AI + cargo/web build |
| 11 | 智能合集与回收站 | ✅ 完成 | 2026-12-04 | AI + cargo/web build |
| 12 | 文件夹二期（虚拟文件夹） | ✅ 完成 | 2026-12-04 | AI + cargo/web build |
| 13 | 本地模型管理 | ✅ 完成 | 2026-12-04 | AI + fixture/镜像 URL 验收 |
| 14 | 语义搜索（G2） | ✅ 完成 | 2026-12-05 | AI + headless 浏览器实测 |
| 15 | 素材用户描述 | ✅ 完成 | 2026-12-04 | AI + cargo/tsc |
| 16 | 描述文本 RAG 检索一期 | ✅ 完成 | 2026-12-05 | AI + headless 浏览器实测 |
| 17 | 本地工具安装与更新（ffmpeg / yt-dlp） | ✅ 完成 | 2026-12-05 | AI + 本地镜像 + headless 实测 |
| 18 | 素材采集：yt-dlp 搜索与下载 | ✅ 完成 | 2026-12-06 | AI + headless 实测 + 真下载 |
| 19 | 素材元数据与来源评分 | ✅ 完成 | 2026-12-06 | AI + 真实 ffmpeg 探测 + CDP |
| 20 | 浏览器扩展：侧栏资源嗅探与入库 | ✅ 完成 | 2026-12-06 | 批次 1–6 完成，验收 8 项全覆盖（#2 真 web 5 条、#4 B 站真视频、#8 250 图压测） |
| 21 | 字幕采集、字幕检索与时间点跳转 | ✅ 完成 | 2026-12-06 | AI + 真实 yt-dlp（本地 HLS）+ CDP 14/14 |
| 22 | 本地 ASR 与字幕语义检索 | ✅ 完成 | 2026-12-06 | AI + 真实 whisper.cpp 转写 + CDP 18/18 |
| 23 | 网页素材：链接与摘录 | ✅ 完成 | 2026-12-07 | AI + 真实库迁移 + 真实 HTTP 链路 |
| 24 | 网页剪藏：正文与图片本地化 | ✅ 完成 | 2026-12-07 | AI + 真实库迁移 + 真实 HTTP 链路（含图片落地） |

状态：⬜ 未开始 / 🟨 进行中 / ✅ 完成 / ⛔ 阻塞

---

## 迭代 01 — 骨架与数据库

- [x] `0001_init.sql` 落库，重启幂等
- [x] `Db::connect` 具备 WAL / busy_timeout / 写信号量
- [x] `api-contract` DTO 与路径常量齐全
- [x] `apps/web/src/api/types.ts` 同步
- [x] 4.1–4.8 全部路由注册，未实现返回 501
- [x] health 带 DB 检查
- [x] 错误格式 + tracing + TraceLayer 就位
- [x] 验收命令全绿

## 迭代 02 — 扫描、哈希与缩略图

- [x] `fast_hash` / `full_hash` + 单测
- [x] 扫描：路径优先去重、唯一冲突处理、进度、取消
- [x] 任务队列：续跑、重试终态、在途上限
- [x] 缩略图：图片 / 视频 / 音频 / 占位，三档落库
- [x] `GET /api/assets` / `:id` / `:id/thumbnail`
- [x] SSE 四类事件
- [x] 100 文件验收通过（总数、去重、缩略图）
- [x] 重启恢复（`running` 残留 → `attempts+1` 回队列）

## 迭代 03 — 标签、搜索与智能集合

- [x] FTS 净化 + 单测（`utils/sanitize.rs`）
- [x] `reindex_asset` / `reindex_all` / 启动回填与全部调用时机
- [x] 标签 CRUD、打标/移除、重名 409、改名重建索引
- [x] `/api/search` 多条件 + 分页 + 排序白名单（含空 body）
- [x] 智能集合 CRUD + 动态聚合
- [x] 素材 PATCH / 软删 / 可选删文件
- [x] 中文前缀搜索验收通过（`美食视频.png` 命中、`我的美食.png` 不命中）

## 迭代 04 — 颜色、批量与重复检测

- [x] 颜色提取 + 调色板 + 存量回填（`assets/color.rs`、`JOB_COLOR`、启动补 1000 条）
- [x] 批量打标 / 移除 / 更新 / 删除（`assets/batch.rs`，单事务、上限 500、提交后统一 reindex）
- [x] 重复分组接口（`assets/duplicate.rs`，按 `full_hash` 分组，单组最多 10 条）
- [x] 音频/视频缩略图回归（mp3 波形、mp4 首帧，三档 WebP 均非空）
- [x] 契约同步（Batch / Duplicate DTO + `AssetDTO.color_palette`）

## 迭代 05 — 文件夹监控

- [x] `0002_watch_roots.sql`（`path` 唯一，`recursive` 默认 1）
- [x] watch roots CRUD（`assets/watcher.rs` + 3 条路由，400/409/204 语义齐全）
- [x] 事件去抖（2s 静默 / 5s 强制 flush）+ 稳定性检查（500ms 两次快照）
- [x] 增/改/删增量同步（复用 `scanner::process_file`，删除走 `soft_delete_by_path`）
- [x] 重启恢复监控（启动读 `watch_roots` 自动挂载）
- [x] 自激与半文件防护（data_dir 双重拦截、20MB 分块写入期间不入库）
- [x] `watch://changed` SSE 事件 + 前端类型镜像

## 迭代 06 — 桌面壳集成

- [x] dialog / notification 插件与权限
- [x] `pick_assets` / `reveal_path` / `notify` 命令（4 条单测）
- [x] 托盘三项菜单
- [x] 前端最小“添加素材”入口 + 进度
- [x] 退出无残留进程
- [ ] 人工 GUI 复验（对话框 / 托盘 / 通知）

## 迭代 07 — 前端素材库

**第 1 批：API 地基**
- [x] `ApiError { status, code, details }` + `ErrorResponse` 解析 + 204 空 body
- [x] `apiFetch` 支持 `query` 自动拼串
- [x] `api/assets.ts`：assets / tags / collections / search / system 五组封装 + `thumbnailUrl`
- [x] `api/useApiBaseUrl.ts`（缩略图用）
- [x] `features/assets/hooks.ts`：`queryKeys` / `useAssets`（无限列表）/ `useAsset`

**第 2 批：两栏骨架 + 网格**
- [x] 两栏布局：左侧固定菜单（全部素材 / 未使用 / 智能集合占位）+ 右侧内容区
- [x] 虚拟滚动网格（ResizeObserver 算列数、固定行高、`overscan=3`）
- [x] 卡片：缩略图 / 2 行文件名 / 格式+大小 / 时长角标 / 选中态 / 占位图标
- [x] 首屏骨架、空库空态、加载失败重试、底部加载进度
- [x] 多选：单选、Ctrl/Cmd 切换、Shift 区间、全选已加载、Esc/Ctrl+A
- [x] 选择条（已选 N 项 + 清空，批量操作占位）

**第 3 批：搜索 / 筛选 / 集合**
- [x] `SearchBar`（300ms 防抖、回车立即搜、清空恢复）
- [x] `FilterPanel`（类型 / 宽度 / 时长 / 大小 / 状态 / 来源 / 标签 / 颜色 + 角标 + 重置）
- [x] `FilterChips`（单条条件可删 + 清空全部）
- [x] 筛选状态与 URL 双向同步（`replaceState`，刷新与复制链接都能还原）
- [x] 集合侧栏：固定视图 + 保存当前筛选 + 重命名 + 删除（AlertDialog）
- [x] 排序下拉（最近导入 / 最早导入 / 名称 / 大小 / 时长）
- [x] 修复路由重定向丢 query（`?q=` 被 `/index` 吃掉）

**第 4 批：操作 + 实时**
- [x] 详情抽屉（大图 / 元数据 / 标签增删 / 状态来源 / 定位文件 / ←→）
- [x] 批量操作（打标 / 移标 / 状态 / 删除，>500 分批 + toast）
- [x] 标签管理对话框（新建 / 改名 / 改色 / 删除）
- [x] `useLiveEvents`（analysis/watch → 500ms 合并失效；断线提示）
- [x] 扫描状态提到布局层（`ScanProvider` + `ScanToast`）

**第 5 批：布局与路由**
- [x] `pages/library/_layout.tsx` 两栏壳
- [x] 每个菜单一个路由：`/library/index`、`/library/unused`、`/library/used`、`/library/collections/:id`
- [x] `routeGenerator` 支持最近祖先布局 + 相对路径 + 跳过动态默认页
- [x] `/index` 保留为兼容跳转

## 迭代 08 — 前端能力补齐与整理效率

**第 1 批：重复检测页**
- [x] `pages/library/duplicates.tsx` + 侧栏入口（独立路由）
- [x] 分组摘要（组数 / 可节省空间 / full_hash 短串 / 单项大小 / 文件数）
- [x] 每组预选第一条为保留项，可改选；其余走批量删除
- [x] 删除二次确认：默认只从库移除，勾“同时删磁盘文件”才传 `delete_file: true`
- [x] 删除后失效 `["assets"]` + 重复 query，分页按钮、空态与 >10 条提示

**第 2 批：监控目录页**
- [x] `pages/library/watch-roots.tsx` + 侧栏入口（独立路由）
- [x] `watchRootsApi` 封装（list / create / remove）+ `useWatchRoots`
- [x] 列表（路径 / 递归徽标 / 创建时间）+ 浏览器手输路径 + 桌面原生选目录
- [x] 错误码映射（`INVALID_PATH` 显示后端 message、`DUPLICATE_WATCH_ROOT` → “该目录已在监控中”）
- [x] 删除二次确认（只停监控，不动素材与文件）+ 失效 `["watch-roots"]`

**第 3 批：列表视图 + 按筛选全选**
- [x] `AssetList.tsx`：固定行高 52 / overscan=5 / 虚拟滚动 / 固定 10 列
- [x] 网格/列表切换按钮，URL `view=list`（grid 省略），深链可还原；选择跨视图保留
- [x] 工具条“选择全部结果（N）”+ 二次确认 + `POST /api/search/ids` 取全量 id
- [x] `chunkIds` 公共分批 helper，全选结果走 500 分批批量（SelectionBar 复用）
- [x] 契约同步：`SEARCH_IDS_PATH` / `SearchIdsResponse`（Rust + TS 镜像）
- [x] 服务端 `run_search_ids` / `execute_search_ids` 复用 `push_where`，空 body 兼容 + 非法筛选 400

**验收**
- [x] `cargo check` / `cargo test`（145 passed）/ `cargo clippy`（0 warning）/ `cargo fmt`
- [x] `pnpm --filter web build` + `lint`（0 error，4 既有 warning）
- [x] headless Chrome + CDP 实测 15 项：重复页 4/4、监控页 4/4、列表与全选 4/4、ids 接口 3 项 API 断言

## 迭代 09 — IA 改版与导航收敛

> 计划：[`iterations/09-F1-IA改版与导航收敛.md`](./iterations/09-F1-IA改版与导航收敛.md) · 形态：[`desgin/ui与功能.md`](./desgin/ui与功能.md)

- [x] 路由与兼容重定向（`/unused` `/used` → `/index`；`/duplicates` → `/settings#duplicates`；`/watch-roots` `/folders/:id` → `/folders`）
- [x] 侧栏定稿：全部 / 标签 / 采集 / 回收站 → 文件夹壳 → 智能合集 → 设置
- [x] 采集 / 回收站 / 文件夹占位页；设置页内嵌重复检测（`DuplicatesView embedded`）
- [x] `defaultPage.index` 纠正为 `/index`；`pnpm --filter web build` 通过

## 迭代 10 — 文件夹一期

> 计划：[`iterations/10-F2-文件夹一期.md`](./iterations/10-F2-文件夹一期.md)

- [x] `path_prefix` / `include_subfolders` 契约 + search/ids WHERE + 单测
- [x] `GET /api/watch-roots/{id}/subfolders` 子目录聚合
- [x] FolderTree：添加/移除/刷新/懒展开；添加后扫描
- [x] `/folders` 引导页 + `/folders/:id?sub=` 接 LibraryView；面包屑与「含子文件夹」

## 迭代 11 — 智能合集与回收站

> 计划：[`iterations/11-F3-智能合集与回收站.md`](./iterations/11-F3-智能合集与回收站.md)

- [x] `CollectionRuleBar`：规则摘要 + 编辑规则（PATCH filter）+ AI 占位
- [x] 回收站 API：`GET /api/trash`、`POST /api/assets/{id}/restore`、`DELETE /api/trash/{id}`、`POST /api/trash/empty`
- [x] `/trash` 页：还原 / 彻底删除 / 清空；路径冲突提示 `ASSET_PATH_CONFLICT`

## 迭代 12 — 文件夹二期（虚拟文件夹）

> 计划：[`iterations/12-F4-文件夹二期-虚拟文件夹.md`](./iterations/12-F4-文件夹二期-虚拟文件夹.md)

- [x] D-055 + `0003_virtual_folders.sql` + `/api/virtual-folders*` + search `virtual_folder_id`
- [x] 侧栏物理/虚拟合并；`/folders/v/:id`；拖拽与批量加入/移出

## 迭代 13 — 本地模型管理（G1）

> 计划：[`iterations/13-G1-本地模型管理.md`](./iterations/13-G1-本地模型管理.md)

- [x] D-056 + `crates/model-runtime`（catalog / 下载 / 校验；fixture 单测）
- [x] `/api/models*` + 设置页「模型管理」（官方/国内源）
- [x] 内置清单真实 sha256（Xenova ONNX + Qwen2.5-0.5B GGUF）；apiFetch 兼容 202 空 body

## 迭代 14 — 语义搜索（G2）

> 计划：[`iterations/14-G2-语义搜索.md`](./iterations/14-G2-语义搜索.md)  
> 报告：[`reports/2026-12-05-迭代14G2-验收与相似度分数.md`](./reports/2026-12-05-迭代14G2-验收与相似度分数.md)

- [x] ClipEncoder（ort）+ embed 任务 / `asset_embeddings`
- [x] `semantic_query` / 以图相似 + 工具栏
- [x] `AssetDTO.score` 相似度分数（后端回填 + 网格徽标 / 列表列 + 语义模式锁「按相似度」）
- [x] 回填只挡 `pending/running` 任务（修：模型后装时 done+skipped 任务永久挡住补向量）
- [x] 端到端验收：装 CLIP（镜像）→ 新图自动出向量 → 中文语义搜 / 以图找相似 / 分数单调 → headless 前端 17 项断言

## 迭代 15 — 素材用户描述

> 计划：[`iterations/15-素材描述.md`](./iterations/15-素材描述.md)

- [x] `description` 字段 + PATCH 清空
- [x] FTS `description` 列 + 改描述同步 reindex
- [x] 详情抽屉文本框（失焦提交）
- [x] `cargo check -p server` / web `tsc` 通过

## 迭代 16 — 描述文本 RAG 检索（一期）

> 计划：[`iterations/16-G4-描述文本RAG检索.md`](./iterations/16-G4-描述文本RAG检索.md) · ADR：D-059

- [x] 文档 + D-059
- [x] `embedding_text` role + 中文文本 embedding + `TextEncoder`
- [x] `embed_text` 任务 / description 变更入队 / 启动回填 / 清空删向量
- [x] `semantic_engine` 路由 + 契约双端同步
- [x] 引擎切换 UI（视觉 / 描述）+ `MODEL_NOT_READY` 可读提示
- [x] 前端引擎切换 + URL `engine=text`
- [x] cargo test / clippy / web build + 文本召回验收

## 迭代 17 — 本地工具安装与更新

> 计划：[`iterations/17-本地工具安装与更新.md`](./iterations/17-本地工具安装与更新.md) · ADR：D-060  
> 报告：[`reports/2026-12-05-迭代17-外部工具安装与更新验证.md`](./reports/2026-12-05-迭代17-外部工具安装与更新验证.md)

- [x] 文档 + D-060 + 契约（`/api/tools*`）
- [x] `model-runtime/tool`：版本探测 / 最新版查询 / 下载解压 / 版本指针
- [x] 服务端路由 + ffmpeg 解析接入（装完即生效，不再启动期缓存）
- [x] 设置页「外部工具」区块（状态 / 进度 / 安装 / 更新 / 删除 / 加速前缀）
- [x] 端到端：本地镜像驱动真下载链路 + 校验拦截 + 取消 + 缩略图回归 + headless 16 项断言

---

## 阻塞记录

| 日期 | 迭代 | 问题 | 处理 |
|---|---|---|---|
| | | | |

## 迭代 18 — 素材采集：yt-dlp 搜索与下载

- [x] 契约：`/api/collect*` 路径 + `Collect*` / `DownloadTask*` DTO
- [x] `model-runtime/ytdlp`：搜索与下载参数构建、进度/完成/错误行解析（11 条单测）
- [x] `0006_download_tasks.sql` + 任务状态机（claim 原子化、重启回收成 paused）
- [x] 搜索接口：B 站 412 绕行（Referer + UA）、5 分钟缓存、条数上限 20
- [x] 下载执行器：进程树杀、进度内存态 + 2s 节流落库、完成后 `scanner::process_file` 入库
- [x] 暂停 / 继续 / 取消 / 删除；`.part` 保留与清理
- [x] 前端 `/collect` 从占位页改为可用页（搜索 / 直链 / 画质 / 任务操作）
- [x] 并发上限 2；第 3 个任务排队
- [x] 端到端：CDP 23/23，重启恢复实测，缩略图回归

---

## 浏览器扩展 — 开发环境

> ADR：[D-063](./DECISIONS.md) · 说明：[`apps/browser-extension/README.md`](../apps/browser-extension/README.md)（迭代文档待补）

- [x] 从 create-vite 模板改造成 MV3 扩展：清掉模板入口，manifest 收进 `manifest.config.ts`
- [x] CRXJS 3 + Vite 8 打通，`popup` / `background` / `content` 三入口 `pnpm dev:ext` 与 `pnpm build:ext` 均可用
- [x] `src/shared`：运行时地址、消息协议（`mediaforge:` 前缀）、探活请求
- [x] dev server 固定 `127.0.0.1:5174`；`host_permissions` 由 `VITE_API_BASE_URL` / `VITE_WEB_BASE_URL` 编译期推导
- [x] popup 用 Tailwind 4 + `@hdm/ui`，React Compiler 与 `apps/web` 一致；`oxlint` 0 warning
- [x] headless Edge 端到端：popup 渲染 / 探活服务端（版本号回显）/ 内容脚本消息（3 图 1 视频）PASS
- [ ] 业务功能：把页面图片/视频收进素材库（需要服务端新接口）
- [ ] 打包 zip 与商店分发

---

## 迭代 21 — 字幕采集、字幕检索与时间点跳转

> 计划：[`iterations/21-字幕采集与检索.md`](./iterations/21-字幕采集与检索.md) · ADR：D-067 · 报告：[`reports/2026-12-06-迭代21-字幕采集与检索验证.md`](./reports/2026-12-06-迭代21-字幕采集与检索验证.md)
> 定位：下载的视频自动带字幕；按台词搜到视频并跳到那句台词；详情面板能真正播放

- [x] 契约：`ASSET_CONTENT_PATH` / `ASSET_SUBTITLES_PATH` / `ASSET_SUBTITLE_BY_LANG_PATH` / `ASSET_SUBTITLE_FETCH_PATH` / `SUBTITLES_SEARCH_PATH` + `Subtitle*` DTO
- [x] `assets/content.rs`：手写单段 Range（`a-b` / `a-` / `-n`）、206 + `Content-Range`、ETag/304、越界 416、流式写出不读全量；11 条单测
- [x] `0008_subtitles.sql`：`asset_subtitles`（UNIQUE 语言）/ `subtitle_segments`（`start_ms` 索引）/ `subtitle_segments_fts`（`tokenize='trigram'`）
- [x] `assets/subtitle.rs`：VTT/SRT 解析、清洗归一（去标签/实体/纯标点、重复行合并、重叠抬升、非法时长兜底）、落盘 `subtitles/{asset_id}.{lang}.vtt`、入库、索引先删后插；31 条单测
- [x] 采集侧：`download_args` 加字幕参数（`--write-subs` / `--write-auto-subs` / `--sub-langs` / `--convert-subs`），字幕暂存目录 → 完成后 ingest 首选语言
- [x] 手动补拉：`POST /api/assets/{id}/subtitles/fetch`（`created` / `none` / `exists` / 无来源 409 / 缺工具 409）
- [x] 检索：`POST /api/subtitles/search`，全部词 ≥3 字符走 trigram MATCH，否则整句退 `LIKE` 兜底；命中拼前后各 1 条上下文
- [x] 软删/硬删同时摘字幕 FTS + 片段 + 轨，并删 `.vtt`；还原不恢复字幕（设计）
- [x] 前端：`AssetPlayer`（`<video>`/`<audio>` + 自绘字幕浮层 + `seek` 请求）、`SubtitleHits`（延迟检索 + 点击跳转）、详情面板字幕行与「获取字幕」
- [x] 端到端：本地 HLS 走真实 yt-dlp（`subtitles/{id}.und.vtt` 落盘、2 条片段、`downloads/` 无残留）+ 无字幕视频仍成功
- [x] CDP 14/14：命中区渲染 / 点开抽屉 / 打开即 `currentTime=0.547`（对应 `start_ms=547`）/ 浮层跟随播放
- [x] 门禁：cargo test 4 / 34 / 254 全绿，clippy 0 warning，web build 通过，lint 0 error（8 条既有 warning）
- [ ] 未做（明确记录）：B 站登录态拉 CC 字幕（需 cookie，涉及读浏览器数据，单独设计）；英文语料命中用例

---

## 迭代 20 — 浏览器扩展：侧栏资源嗅探与入库

> 计划：[`iterations/20-浏览器扩展-侧栏嗅探与入库.md`](./iterations/20-浏览器扩展-侧栏嗅探与入库.md) · ADR：D-064（定位）、D-065（导入接口细节）、D-066（端口区间与探测）、D-068（侧栏与 DOM 嗅探）、D-070（网络嗅探与三路合并）、D-071（入库两路）
> 定位：扩展只做「采集入口」，不复制素材库；侧栏为主入口，右键 + popup 为辅

- [x] 契约：`IMPORT_URL_PATH` + `ImportUrlRequest/Response`；`ErrorResponse` 复用
- [x] `assets/import.rs`：URL 校验（http/https、私网拒绝、重定向逐跳校验）、带 Referer/UA 下载、落 `imports/{yyyymm}/`、`scanner::process_file` 入库、`source_url` 回填、按 `source_url` + `fast_hash` 去重
- [x] 错误码：`INVALID_URL` / `UNSUPPORTED_TYPE` / `FETCH_FAILED`（超限复用 `FILE_TOO_LARGE`）
- [x] 验证：11 项单测 + HTTP 层错误码单测；真实服务端导入公网图片 201、重复导入 `deduped=true`、缩略图/主色/来源就绪
- [x] `ServerConfig::embedded()` 改固定区间 3000–3010（`port_attempts` / `port_candidates()` / validate 后立刻绑端口）；`from_env()` 保持只试 `HDM_SERVER_PORT`
- [x] 扩展端口发现：`API_CANDIDATES`（显式本机地址优先 + 3000–3010）+ 并行探测（1.5s/个、必须带 `version`）+ `chrome.storage` 记忆 + `force` 重扫；`host_permissions` 覆盖整段（12 条）；popup 显示实际地址 / 「已探测端口 x–y」
- [x] 验证：3 项端口单测（区间、跳过占用、单端口占用报 `AddrInUse`）+ 端到端（测试区间 3040–3050：连 3045 → 换到 3050 后点「重新检测」自动跟随）+ 生产包连上真实运行的 3000（v0.1.0）
- [x] 侧栏骨架：`side_panel.default_path` + `sidePanel` 权限、目标标签页解析（`windows.getCurrent` → `tabs.query`）、`tabs.onActivated/onUpdated` 跟随、连接横幅 / 空态 / 错态、popup「打开侧栏」入口
- [x] DOM 嗅探：`content/sniff.ts`（img 的 srcset/picture/原图链接/data-src、video 的 src/source/poster、audio）、按 `kind|url` 去重、600 条上限、内联流与不可入库格式计数
- [x] 列表与筛选：缩略图 / 类型 / 尺寸 / 域名、图片·视频·音频分类计数、「隐藏小图（<64px）」、60 条分页
- [x] 验证：headless Edge 端到端（测试区间 3060–3070、假服务端 3065）7 条素材、srcset 取 1600w、外链原图、懒加载、小图过滤 4 条、类型筛选 5/1/1、切换标签页归零、`chrome.sidePanel.getOptions` 已注册
- [x] 网络嗅探：`webRequest` 权限 + `background/network.ts`（`onHeadersReceived` 只观察、`frameId===0`/2xx/类型三过滤、`content-type` 判型、HLS 分片只计数、内存 Map + `storage.session` 镜像、导航/关页清理）
- [x] 三路合并：`shared/merge.ts`（`kind|规范化 URL` 去重，`dom > network > performance`，体积只沿用高优先级来源）+ `content/sniff.ts` 收 `performance` 资源条目（首屏兜底）
- [x] 侧栏：排序下拉（页面顺序/按大小/按尺寸）+「网络 / 性能」来源徽标 + 底部「额外发现 N 条 · 已忽略 N 个流分片」；`shared/keepalive.ts` 侧栏打开期间保活 worker（关闭即断开）
- [x] 验证：headless Edge 端到端（测试区间 3060–3070）首屏 6 条 → 唤醒 worker 后新请求 → 9 条；无扩展名 CDN 图靠 `content-type` 认出并显示 200 KB；4MB 图按大小第一、800×600 按尺寸第一；流分片只计数；切页后记录清空
- [x] 入库两路：图片 `POST /api/import/url`（并发 3 队列 + 单条状态机 `done/deduped/error`）、音视频 / 整页 `POST /api/collect/tasks` + 2s 轮询进度；所有 HTTP 只在 service worker 发（`background/api.ts`）
- [x] 错误码翻译（`shared/errors.ts`）、右键菜单 4 项（`background/context-menu.ts` + `contextMenus` 权限）、最近入库 storage + toolbar 徽标、popup「最近入库」与采集进度、侧栏「全选 / 入库选中 / 采集本页」操作条与逐行状态徽标
- [x] 验证：headless Edge 端到端（测试区间 3060–3070、假服务端 3065）30 项全 PASS——5 个 import 请求带 referer/file_name、并发峰值实测 3、3 已入库/1 已存在/1 失败且中文原因、已完成不重发只重试失败项、采集本页用页面地址建任务并轮询到完成、右键 4 项注册、360px 窄侧栏无溢出
- [x] 验收 #2（真实链路）：独立数据目录 + 3065 真服务端 + 5 张公网图 + web 构建指向 3065，headless Edge 24 项 PASS——库内 5 条、5 条 `source_url` 对应原图、缩略图与主色异步结算完成后就绪、缩略图接口 200、web 端 5 张卡片缩略图全部真实解码；picsum 302 后的 CDN 直链被内容哈希判重（「已存在」），库内仍 5 条
- [x] 验收 #4（真实链路）：真 B 站视频页 `BV1fp9dBpEwy` → 侧栏「采集本页」→ PATH 里的 yt-dlp 真下载，任务 `completed`/进度 1，popup 与侧栏显示「完成」；库内 `BV1fp9dBpEwy.mp4` 1.37 MB / 36.69s，`platform_source=哔哩哔哩`、缩略图就绪、web 可见（17 项 PASS）
- [x] 验收 #8（压测）：250 图页面侧栏 444ms 嗅探完；DOM 恒定 60 行、40 步滚动 2ms、全选覆盖 250 条、两次展开到 120/180 行勾选不变（13 项 PASS）
- [x] 修复 B 站首页封面漏识别（D-072）：`<picture>` 的 AVIF 只做预览、入库回退 WebP/JPEG；图片后缀正则放行 `jpg@672w_378h_1c_!web-home-common-cover` 这类 `@...` 尾缀；真 B 站首页侧栏 3 条 → 36 条，入库地址全为可解码格式（typecheck / lint / 真链路 PASS）
- [x] 请求头透传（D-073）：`onSendHeaders` + `extraHeaders` 抓取 `referer/cookie/user-agent`，只在 SW 内存暂存、5 分钟过期；按 `thumbnailUrl` 找到浏览器实际请求的 AVIF 地址取头；契约新增可选 `cookie/user_agent`，服务端校验后逐跳使用、跨站重定向丢弃；防盗链真链路 5 项 PASS（12 单测 / clippy 0 warning）

## 迭代 19 — 媒体元数据、来源地址与评分

- [x] `0007_asset_source_rating.sql`：`source_url` / `rating` + 条件索引
- [x] `assets/probe.rs`：`ffmpeg -i` 解析（时长/宽高/帧率/采样率/声道、旋转、attached_pic 跳过），8 条单测
- [x] 探测挂在 `thumbnail` 任务上；失败不判任务失败
- [x] 启动回填：视频/音频 `duration_ms IS NULL` 重新入队，`failed` 允许重试、`done` 不算豁免
- [x] 采集入库回填 `source_url` 与 `platform_source`（只在为空时写）
- [x] 评分 1–5 / 0 清除 / 非法值 400；`source_url` 只认 http(s)
- [x] 详情面板：`采样率` 行、`评分` 星标、「来源链接」输入 + 外链按钮
- [x] 端到端：3 个历史 mp4 回填成功，新下载带来源，CDP 15/15

## 迭代 22 — 本地 ASR 与字幕语义检索

- [x] 契约：`SubtitleSearchRequest.semantic` / `SubtitleHitDTO.score` / `semantic_engine = subtitle` / `TranscribeStartResponse` / `TranscribeStatusDTO`；`types.ts` 手写镜像
- [x] 工具层：`ToolId::Whisper`（最近 15 个 release 挑带 `whisper-bin-x64.zip` 的、`extract_bundle` 整包平铺 exe + DLL、digest 校验）+ `ModelRole::AsrWhisper` / `whisper-small-q5_1` 进 catalog；`EnabledModelDir` 新增 `enabled_file` / `is_role_enabled`
- [x] 转写任务：`JOB_TRANSCRIBE`（优先级 6、并发 1）+ ffmpeg 抽 16k 单声道 + whisper-cli `-l auto` 抓语言 + `ingest_file(source="asr")`；`POST/GET /api/assets/{id}/subtitles/transcribe`；启动时清 `tmp/asr`
- [x] `0009_subtitle_windows.sql` + 窗口合并（≤12s / ≤120 字）+ `JOB_EMBED_SUBTITLE` + 字幕语义检索 + `/api/search engine=subtitle`（按 asset 取 max）
- [x] 前端：详情面板「本地转写」+ 状态轮询 + 缺依赖提示；命中区字面/语义切换 + 分数；语义引擎组加「台词」
- [x] 软删 / 硬删清 `subtitle_windows`；字幕变更自动入队窗口编码；`Db::write` 不重入
- [x] 静音保护：`wav_is_silent_sync` 扫 PCM 峰值，纯静音 `skipped=silent_audio`，不写幻觉字幕（D-069 第 13 条）
- [x] 端到端：真实安装 whisper 1.9.6 / ggml-small-q5_1；11s 视频 16s 转写完成；字面 6 组 + 语义 5 组 + 引擎对照；缺依赖 / 503 / 静音 / 软删 / 重启幂等全验
- [x] CDP 18/18（含「字面 0 条 → 点语义命中 0.665」「点本地转写走完整状态机」「台词引擎选中」）
- [x] 门禁：`cargo test` 4 / 41 / 265、clippy 0 warning、web build、lint 0 error；验证报告 `docs/reports/2026-12-06-迭代22-本地ASR与字幕语义检索验证.md`
- [ ] 明确未做：`assets_fts.transcript` 未灌台词文本、跨语言检索、词级时间戳、说话人分离、GPU 包、校正 UI、B 站登录态 CC 字幕

## 迭代 23 — 网页素材：链接与摘录

- [x] `0011_asset_links.sql`：`assets.asset_kind`（file/link/text）；路径唯一索引改为只约束 `file`，新增链接按 `source_url` 唯一；`DROP TABLE saved_items`（收集箱取消）
- [x] 契约：`AssetKind` + `AssetDTO.kind`、`CreateLinkRequest` / `CreateTextRequest` / `CreateWebAssetResponse`、`ASSET_LINKS_PATH` / `ASSET_TEXTS_PATH`；web `types.ts` 手写镜像
- [x] 服务端 `assets/web.rs`：链接按网址幂等且不覆盖已有标题、摘录按 (来源页, 正文) 去重、正文进 `description` 并被 FTS 收录；查重与写入同一写许可
- [x] 「当文件用」的路径全部让开：`/content` 非文件 415、删源文件/还原缩略图只对 file、还原冲突检查按种类分支
- [x] 前端：`AssetCard` 链接显示域名、摘录显示正文；`AssetDetailDrawer` 按种类换预览与元数据，文件专属操作对非文件隐藏；无「收集箱」入口与 `/saved` 路由
- [x] 扩展：右键「收藏本页链接 / 收藏此链接 / 保存选中文本」→ `/api/assets/links|texts`，结果进「最近入库」+ 徽标
- [x] 门禁：服务端 269 单测、clippy 0 warning、扩展 typecheck+lint+build、web tsc+lint+build
- [x] 真实库迁移（31 条素材，0010 → 0011）+ 真实 HTTP 链路（列表/收藏/重复/摘录/搜索/回收站/彻底删）
- [ ] 装扩展后右键 → 素材库出现卡片（人工或带扩展的 headless）
- [ ] 明确未做：正文抓取（Readability + turndown）、整页/区域截图、链接 URL 词中片段检索（T-01）

## 迭代 24 — 网页剪藏：正文与图片本地化

- [x] `0012_web_clips.sql`：`assets.content` 存正文 markdown；`assets_fts` 重建加入 `content`（FTS5 不能 ALTER），启动 `ensure_fts_backfill` 回填
- [x] 契约：`AssetDTO.content`（只在详情返回）、`CreateClipRequest` / `ClipImage` / `ClipCreateResponse`、`ASSET_CLIPS_PATH`；web `types.ts` 镜像
- [x] 服务端 `assets/web.rs::create_clip`：按 `source_url` 幂等升级（补正文不新建）、图片先落地再写库、`mf-asset://<id>` 占位替换；`asset_detail` 补正文
- [x] 扩展：`@mozilla/readability` + `turndown` 进 content script（+51 KB）；`clipExtract` 消息；图片转绝对地址并去重；提不出正文 / 服务端拒收静默退回「只存链接」
- [x] 右键菜单：page 上下文第一项改为「剪藏本页内容到素材库」，yt-dlp 入口改名「下载本页音视频到 MediaForge」并后移
- [x] 前端：`ClipMarkdown`（react-markdown + remark-gfm）渲染正文并替换 `mf-asset://`；详情预览区加高、元数据显示正文字数
- [x] 门禁：服务端 271 单测、clippy 0 warning、扩展 typecheck+lint+build、web tsc+lint+build
- [x] 真实库副本：0012 已应用（34 条素材无损、FTS 回填 34 行）；HTTP 链路：剪藏 201 → 重复 200+deduped → 图片落地并替换 → 详情带正文/列表不带 → 正文可搜 → 图片为独立 file 素材
- [x] 边界：链接升级为剪藏同一条记录、空正文 400、非法 URL 400、坏图不阻断（`images_failed=1`）
- [ ] 装扩展后右键实测（内容脚本注入 + 目标站点上的 Readability 表现）
- [ ] 明确未做：整页/区域截图、卡片区分「剪藏 / 纯链接」（需 `has_content` 标记）、yt-dlp 失败的可见反馈

## 迭代 25 — 网页截图：整页与区域

- [x] `0013_screenshots.sql`：`assets.capture_kind`（`page` / `region` / NULL）。**不新增 `AssetKind`**：截图就是 `file` 素材，否则 `/content` 415、缩略图与还原都要开分支（D-076）
- [x] 契约：`CaptureKind`、`AssetDTO.capture_kind` / `has_content`、`ScreenshotQuery` / `ScreenshotCreateResponse`、`ASSET_SCREENSHOTS_PATH`；web `types.ts` 镜像
- [x] 服务端 `assets/screenshot.rs`：PNG 魔数 + 尺寸校验、`{标题} - 整页截图.png` 落盘（撞名 ` (2)`，先写 `.part`）、复用 `process_file` / `resolve_asset`、新记录才写 `capture_kind` + 尺寸 + 来源
- [x] 路由 `POST /api/assets/screenshots`：原始 PNG 请求体 + query 元信息，**单独叠 `DefaultBodyLimit::max(32MB)`**（axum 默认 2MB 会先 413）
- [x] 列表 `has_content` 现算（`ASSET_COLUMNS` 一条表达式，四处查询同时生效，D-077）
- [x] 扩展：`content/capture.ts`（隐藏 fixed/sticky、滚到位置、还原、区域遮罩拖框）、`background/screenshot.ts`（逐屏 `captureVisibleTab` + `OffscreenCanvas` 按实际 `scrollY` 拼接、550ms 限流、30000px 上限、dataURL 手工解码）、`api.ts` 支持二进制上传
- [x] 右键菜单：「整页截图存入素材库」「框选区域截图存入素材库」排在剪藏之后；成功 / 失败 / 用户取消三种回音区分
- [x] 前端：`AssetCard` 左下角角标（整页截图 / 区域截图 / 剪藏 / 链接 / 摘录）、链接行文案随 `has_content` 变化；`AssetDetailDrawer` 元数据加「来源」
- [x] 门禁：服务端 276 单测、clippy 0 warning、扩展 typecheck+lint+build、web tsc+lint+build
- [x] 真实库副本：0013 无损应用（迁移前后 94 条素材不变）；HTTP 链路：上传 201 → 同内容 200+deduped（不新增）→ 同页两张并存（96 条）→ 列表带 `capture_kind` / `has_content` → 原图字节一致 → 缩略图生成
- [ ] 装扩展后右键实测整页（拼接接缝、懒加载页面）与区域（拖框、Esc 取消）
- [ ] 明确未做：截图标注 / 打码、文字 OCR、长截图手动分段、yt-dlp 失败的可见反馈

## 迭代 26 — 剪藏配图内联 + 框选可调整

- [x] `0014_clip_attachments.sql`：`assets.attachment_of`（宿主素材 id，NULL = 独立素材）+ 部分索引。**不新增 `AssetKind`**：附件仍是 `file`，只是不参与浏览（D-078）
- [x] 可见性单点定义 `db::VISIBLE_FILTER`：列表 / 搜索（含 ids 与语义候选池）/ 重复检测三处复用，杜绝「列表看不到、搜索搜得到」
- [x] `create_clip`：新下载的图标成附件（`deduped` 的不动，可能是用户自己的图或另一篇剪藏在用），与写正文同一事务
- [x] 存量回填 `web::backfill_attachment_marks`：扫 `content LIKE '%mf-asset://%'` 补标，幂等，启动时执行
- [x] 彻底删除主素材连带清孤儿附件（行 + 缩略图 + FTS + 源文件）；共用图按「有无活素材引用正文」判定保留；软删不动附件
- [x] 扩展 `selectRegion` 重写：拖框 → 八个把手缩放 / 框内拖动移位 → 确认按钮 / Enter / 双击，Esc 取消；尺寸实时显示；调整期间锁滚动与滚动键；指针捕获
- [x] 门禁：服务端 281 单测、clippy 0 warning、扩展 typecheck+lint+build、web tsc+lint+build
- [x] 真实库副本：`0014` 应用成功、回填 55 张配图（列表 96 → 41）；HTTP：剪藏带图 201 → 列表只 +1 → 图片 `/content` 200 → 搜索只命中文章 → 彻底删除后行与文件同时消失
- [x] 框选 UI 自动化（Edge headless + CDP）：拖框 → 拉把手 → 拖动位移 → Enter 回传正确矩形并移除遮罩
- [ ] 装扩展后人工过一遍：真实页面上的框选手感（把手命中区、工具条遮挡）
- [ ] 明确未做：截图标注 / 打码、OCR、把附件「提为独立素材」的入口、删除主素材时清理已在回收站的附件
