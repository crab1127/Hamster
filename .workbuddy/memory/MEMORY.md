# 项目长期记忆（hdm-assets / MediaForge）

## 文档与开发方式

- 开发任务书在 `docs/iterations/`：`00-基线` + 01~08 迭代文档（08 已完成）；开工先读基线，再读当前迭代。
- `docs/项目整体需求与架构.md` 只作背景与长期规划，不作为逐条任务清单。
- 进度写 `docs/PROGRESS.md`，技术取舍写 `docs/DECISIONS.md`（ADR，编号递增，不翻案）。
- 任何与迭代文档冲突的实现：先改文档，再改代码。

## 契约与结构

- 跨端 DTO / 路径常量唯一事实源：`crates/api-contract/src/lib.rs`；`apps/web/src/api/types.ts` 手写同名镜像（snake_case）。
- 素材域固定落 `apps/server/src/assets/`，不要用 `features/<name>.rs`。
- 表结构以 `apps/server/migrations/` 为准，新增只加 `000N_*.sql`，不改历史 migration。

## 技术硬约束

- SQLx 只用运行时 `query` / `query_as`，不用 `query!` 宏。
- SQLite：WAL + `busy_timeout=5s` + `Db::write()`（Semaphore(1)）串行写。
- FTS5 用普通虚表 + `asset_id UNINDEXED`，禁止 `content=''`（不支持 DELETE）。
- 中文搜索为前缀匹配（unicode61 整串汉字一个 token），属已知限制，升级 trigram 需先记 ADR。
- 扫描去重顺序：先 `file_path`，再 `fast_hash`；同 hash 且**原路径仍在磁盘** → 副本跳过，原路径消失才算移动（D-018）。
- 缩略图：固定 `{data_dir}/thumbnails/{asset_id}_{size}.webp`，全 WebP；ffmpeg 抽帧到 PNG 再由 `image` 转码（D-019）。
- 任务队列：可重试失败 `attempts+1 / priority-1` 回 pending，不可恢复直接 failed；启动时 `recover_stale_jobs` 把残留 running 计一次尝试（D-020/021）。
- handler 收 `Result<Query<T>, QueryRejection>` / `Result<Json<T>, JsonRejection>`，把 axum 原生 400/422 收进统一 `ErrorResponse`（D-022）。
- `cargo test` / `clippy` 不刷新 `server.exe`；端到端验收前必须 `cargo build -p server`，否则测的是旧二进制。
- FTS 维护一律在既有 `Db::write` 闭包内调 `search::*_in(&pool, …)`；`Db::write` 不可重入，闭包里再调 `reindex_asset(db)` 会死锁（D-026）。
- 搜索参数：排序非法值回落默认（不报错），条件非法（min>max / page<=0 / 非 HEX 颜色）才 400 `INVALID_FILTER`（D-027）。
- 软删同时摘 FTS 行、删缩略图、撤回 pending/running 任务；`delete_file=true` 才删源文件且必须过 `utils::path::is_deletable_file`（D-028）。
- 颜色：缩 64×64、4bit 量化、桶内均值出 `#rrggbb`，`color_palette[0]` 恒等于主色；`color` 任务只对图片入队，内容变化时清空颜色字段（D-030/031）。
- 批量 `/api/assets/batch`：单事务、上限 500、**提交后**统一 `reindex_assets_in`；打标/移标 `affected` 按关系行数计（D-033）。
- 重复检测只认 `full_hash`；正常扫描的库通常为空（D-018 已拦副本），别把它当回归指标（D-034）。
- 文件夹监控在 `assets/watcher.rs`：回调只 `try_send`；2s 静默 + 5s 强制 flush；增删**按处理时文件是否还在**判定，不看事件类型（D-035/037）。
- 监控入库必须复用 `scanner::process_file`，删除必须走 `db::soft_delete_by_path`（软删 + 摘 FTS + 删缩略图）；监控永不删源文件；过滤 `data_dir` 要双重（加目录时拒绝 + 事件时再挡），否则缩略图自激（D-039）。
- 桌面壳只做三件事：选路径、reveal、发通知（`apps/desktop/src/commands.rs`）；扫描/入库一律走 HTTP，壳里不查库、不算哈希（D-040）。
- 托盘“添加素材”= 先 focus 主窗口再看 `emit("tray://add-assets")`，事件名在 Rust 与 `apps/web/src/lib/desktop.ts` 双份镜像。
- 扫描进度用 1s 轮询 `/api/assets/scan/{id}/status`，不用 SSE；SSE（`features/live/useLiveEvents`）只承载 `analysis://done|failed` 与 `watch://changed`，前端 500ms 合并失效 `["assets"]`，断线要在右上角显性提示（D-041）。
- ffmpeg 分发未定（T-02）：`fetch:everything` 已删，`bundle.resources` 里也没有 `sidecars/*`（D-042）。
- 本机 `localhost` 可能先解析到 `::1` 而命中别的服务，验收统一写 `127.0.0.1`。
- 前端是「布局 + 独立路由」：`pages/library/_layout.tsx`（`LibraryShell`：侧栏 + Outlet + ScanToast + SSE 提示）下挂 `/library/index`、`/library/unused`、`/library/used`、`/library/collections/:id`；侧栏用 `NavLink`，`/index` 只是兼容跳转（D-046）。网格用原生 `overflow-y-auto` + `@tanstack/react-virtual` 固定行高（190+12），列数按 `ResizeObserver` 宽度算，滚动容器必须始终挂载（D-043）。
- 数据源只有一个 hook：`useLibraryAssets(source)`，`{kind:"all"}` 走 `/api/assets`、`{kind:"search"}` 走 `/api/search`（page_size=100）；缩略图 `assetsApi.thumbnailUrl(baseUrl, id, size)`，baseUrl 由 `useApiBaseUrl()` 给。queryKey 统一挂 `["assets", …]`，`invalidateQueries(["assets"])` 靠前缀命中。
- 筛选状态以 URL 为唯一事实源（`filters.ts`），写入用 `navigate(..., {replace:true})`（HashRouter 下直接改 `window.history` 会冲掉 hash）；数字字段存字符串。集合条件与 URL 附加条件**叠加**（`mergeFilter`，非空覆盖），面板只编辑附加条件，不再「改条件就退出集合」；仍不调 `/api/collections/{id}/assets`（D-044/047）。`view=list` 也进 URL（grid 省略）。
- 实际跑在 BrowserRouter：NavLink href 是 `/library/xxx`（无 `#`）、读 `location.search` 不是 `location.hash`（CDP 断言注意）。批量分批统一用 `lib/batch.ts` 的 `chunkIds`（500/500/1），SelectionBar 与全选结果共用。
- `/api/search/ids`（D-050/051）只取当前筛选命中 id、忽略 page/sort、固定按 created_at+id 排序，复用 `push_where` 保证与 `/api/search` 同 total；全选结果是 id 集合，SelectionBar 不关心顺序。
- `routeGenerator` 按「最近祖先布局」挂页面并把子路径相对化；layout 的默认页重定向必须跳过含 `:`/`*` 的子路由（D-049）。
- `appRouter` 的默认页重定向必须保留 query（`RedirectKeepingSearch`），否则 `/index` 会把 `?q=` 吃掉（已修，勿改回裸 `Navigate to`）。
- 前端验收的静态托管必须支持 SPA 回落（`/index?x=1` → index.html）；`python -m http.server` 不行，用 `C:/Users/crab1/AppData/Local/Temp/mf-demo/spa_server.py` 那种写法。
- React Compiler 的 oxlint 规则会拦“渲染期造组件 / 渲染期写 ref”，组件里用返回 JSX 的函数 + effect 同步 ref。
- `pnpm --filter web dev` 在本机被 safe-delete shim 拦住；前端验收用 `VITE_API_BASE_URL=http://127.0.0.1:3101 pnpm --filter web build` + 带 SPA 回落的静态服务器托管 `dist`，再用 headless Chrome + CDP 实际点击验证（截图只能看样式，交互要 CDP）。**漏掉 VITE_API_BASE_URL 会静默失败**：请求回退同源、拿到 index.html，表现为列表空、接口 200 但 JSON 解析失败。
- `cargo tauri dev` 常驻会锁死 `target/debug/.cargo-build-lock`（拒绝访问），此时用 `CARGO_TARGET_DIR=D:/tmp-target` 编译/测试绕过，不要杀用户的 dev 进程。
- D 盘 I/O 会突发劣化（本机实测 SQLite 建库 13~25s，导致 `pool timed out` 假失败）；测试/验收把 `TMP`/`TEMP` 指到 `C:/Users/crab1/AppData/Local/Temp`，并加 `CARGO_INCREMENTAL=0` 规避增量目录锁卡死。
