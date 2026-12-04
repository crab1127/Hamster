# 开发进度

> 更新规则：每轮完成后勾选对应里程碑，并把顶部“当前迭代”改成下一轮。
> 只记状态，不写实现细节；设计与取舍写 [`DECISIONS.md`](./DECISIONS.md)。

**当前迭代**：15 已完成（下一步可选 G3 合集 AI）
**最后更新**：2026-12-04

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
| 14 | 语义搜索（G2） | ✅ 完成 | 2026-12-04 | AI + cargo build |
| 15 | 素材用户描述 | ✅ 完成 | 2026-12-04 | AI + cargo/tsc |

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

- [ ] ClipEncoder（ort）+ embed 任务 / `asset_embeddings`
- [ ] `semantic_query` / 以图相似 + 工具栏

---

## 阻塞记录

| 日期 | 迭代 | 问题 | 处理 |
|---|---|---|---|
| | | | |
