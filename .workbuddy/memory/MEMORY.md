# 项目记忆（hdm-assets / MediaForge）

> 项目文档已重置为 `docs/`（README / architecture / features / data-model / api / ui / development / decisions）。实现与文档冲突以代码为准并回改 docs。只记不看会踩坑的约束。

## 必守
- 契约唯一源 `crates/api-contract/src/`，web 手写 snake_case 镜像。
- **migration 按字节 SHA-384 校验**，换行差异即 `previously applied but has been modified`；`.gitattributes` 必须 `migrations/**/*.sql`（单星只匹配一层）。分 `global/`（libraries、app_settings）与 `library/`（业务表）两套。
- 验证一律 `MEDIAFORGE_APP_DIR` + `MEDIAFORGE_DATA_DIR` + `HDM_SERVER_PORT` + 临时目录，绝不碰真实 Roaming 库；`CARGO_TARGET_DIR=D:/tmp-target`、`CARGO_INCREMENTAL=0`，端到端前先 `cargo build -p server`。
- Windows 下 `Edit`/`Write` 写 CRLF，仓库本来 CRLF：判断整文件 diff 看 `git diff --stat`。只有 `migrations/**/*.sql` 必须 LF。

## 多库
- 两层：`app_dir`（models/tools/**全局库 db**，不随库走）+ 库根（库 db、thumbnails、assets、imports、downloads、subtitles、tmp、`library.json`，随库搬）；`app_dir=None` 退回库根。
- 全局库 `{app_dir}/mediaforge.db`，无 app_dir 时 `{data_dir}/global.db`（同名会撞 `_sqlx_migrations`）。库身份以 `{库根}/library.json` 为准（**必须保留**）；注册表在 `libraries` 表，`register` 先按 root 清旧行再按 id upsert。
- **「当前库」= 请求前缀**：`LibraryContext`（一套 db/config/filter/watch/collect）+ `LibraryRegistry`（`open` 幂等、`resolve` 懒打开、`set_on_open` 补 worker）；`AppState` 只剩全局。
- **库前缀在路由匹配之前剥**（D-096）：库路由只 merge 一次，外层 `Router::new().fallback_service(app).layer(from_fn_with_state(state, rewire_library))` 把 `/{lib}/api/...?q` 改写成 `/api/...?q`。**别用 `nest("/{library_id}")`**：axum 0.8 会把外层参数并进内层，`Path<String>` 看到 `{library_id, id}` → 500（41+7 个 by-id 接口全废）。`Router::layer` 是匹配**之后**跑的，在那里改写 URI 无效。未知库 404 `LIBRARY_NOT_FOUND`，无前缀落默认库。handler 用 `LibState`，函数体不用改。
- **`ServerConfig::for_library(root)`** 只换 `data_dir`/`db_path`，六个 `*_dir()` 自动指对库——别拆出去。库根必须 `normalize_dir`（`D:/a` ≠ `D:\a`，否则素材搬了缩略图还指旧盘）；`rebase_library_paths` 带结尾分隔符防 `D:\lib` 伤 `D:\lib2`。
- **零库启动**：`start()` 只 `open_registered()`，注册表空也照常起（D-095：无「启动库」，`config.data_dir` 不代表任何库，壳只传 `app_dir`）；`create_library` 自动把**第一个库**设为默认库。
- 默认库 `app_settings.collect.default_library_id` + `DefaultCache` 三态（`Unknown` ≠ `Configured(None)`）；裸 `/api/...` 落它，没配就是 404 `LIBRARY_NOT_FOUND`（`default_library` 无隐式回退，`boot()` 已删）。
- 每库一个 `AnalysisWorker`，`WorkerLimits` 全进程共享；`recover_stale_jobs` 在 `registry.open` 里跑。
- **备份 = 换新身份的库副本**（D-017）：`{库}-backup-{ts}/` 含 `VACUUM INTO` 快照 + **新 id** 的 `library.json` + `metadata.json` + `scan-filter.txt`（`all` 再带 assets/thumbnails/subtitles，**不带** imports/downloads/tmp）。**沿用原 id 会把原库登记指到备份目录**（`register` 按 id 覆盖 root）。`GET /api/libraries/{id}/metadata`、`POST /api/libraries/{id}/export` 在**全局前缀**（`GLOBAL_PATHS` 已含 libraries）。
- 前端前缀 `libraryPrefix()` **从 location 解析**（hash 先剥 `#`），localStorage 只记「上次打开的库」；白名单 `GLOBAL_PATHS`（health/library/libraries/models/tools），**新增全局路由必须同步**否则拼成 `/{lib}/api` 404（同 `allow_methods` 坑）。
- 路由 `/library/:id/{assets,collect,tasks}`；`/browser`、`/settings`、`/init` 全局（**无 `/login`、无 403 页**，默认不鉴权）；页面真实路径 `pages/library/[libraryId]/...`，跨文件用 `@assets` 别名。
- **每库一个 `QueryClient`**（LRU 8），所以 69 处 queryKey 不带库 id；全局查询写 `useQuery(opts, rootQueryClient)`——**v5 没有 `queryClient` 选项**。
- `[libraryId]/_layout.tsx`：库不存在回 `/library`、套库 client、`<KeepAliveOutlet/>`；keepAlive 根层 cacheKey 按库，`isForeignLibraryBranch` 丢旧库分支（否则旧 DOM 拿新前缀继续轮询）。
- `storage_mode`：`reference` / `managed`；`ScanMode{index|copy|move}` 走 `ingest_managed`（fast_hash 判重 → 拷到 `{库}/assets/{yyyyMM}/{原名}`，撞名 `-1`，**move 成功才删源**）；库内文件走 `process_file_managed(_in)`。
- **`/init`（`pages/init.@.tsx`）**：`.@` 跳过全部祖先布局 = 全屏，**必须自带 `WindowControls` + `data-tauri-drag-region`**（`decorations:false`，否则关不掉窗口）；库列表空时 `/library` 跳它，已有库则自反跳 `/library`；「导入」同 `POST /api/libraries`，目录已有库时服务端忽略传入 name；新建/导入逻辑在 `lib/librarySetup.ts`。

## 服务端
- 非文件素材（link/text）绕开文件语义：`/content` 415、删源/还原缩略图仅 file。
- WAL + busy_timeout=5s + `Db::write()` 串行写**不可重入**；FTS 在既有闭包内调 `search::*_in`；`assets_fts` 普通虚表、禁 `content=''`；扫描去重先 path 再 fast_hash，重复只认 full_hash。
- 队列可重试回 pending（`attempts+1/priority-1`）；取消 UPDATE 带 `AND state='running'`；软删摘 FTS + 删缩略图 + 撤任务，批量单事务 ≤500。
- watcher 只 try_send（2s 静默/5s flush），永不删源，data_dir 防自激；SSE 只有 `analysis://done|failed`、`watch://changed`。
- **新增 HTTP 方法必须同步 `router.rs` 的 `allow_methods` 手写列表**：漏了 PUT 预检静默失败（「点保存没反应」）。截图路由单独 `DefaultBodyLimit::max(32MB)`。
- CLIP + `bge-small-zh-v1.5`（512 维 CLS+L2），query 加 BGE 前缀、passage 不加；`similar_to_asset_id` 强制 clip。工具在 `{app_dir}/tools/<id>/<version>/`；大下载禁总超时（60s 无字节才断）；yt-dlp 搜索不加 `--flat-playlist`，B 站要 Referer + UA。
- 未分类 = 无标签 ∧ 不在虚拟文件夹 ∧ 不在 watch_roots；`push_where` 三个 NOT，`prepare_filter` 的 LIKE 前缀**必须拼 `%`**。剪藏 `attachment_of` 标内联附件，可见性只在 `db::VISIBLE_FILTER`。

## 验收 / 前端
- `VITE_API_BASE_URL=http://127.0.0.1:<port> pnpm --filter web build` + SPA 静态服务器 + 无头 Edge/CDP，统一 127.0.0.1；漏配静默回同源。
- `cargo test -p server --lib` 全绿：`run_job_once` 要自己补 `pending→running` claim（`mark_done`/`handle_failure` 带 `state='running'` 守卫）。
- 桌面 dev 白屏：`devUrl` 必须 `127.0.0.1:5173`；CDP 调试 `LOCALAPPDATA`/`APPDATA` 指临时目录；沙箱 renderer 加 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--single-process --no-sandbox --disable-gpu"`。
- 素材页筛选以 URL 为唯一事实源；虚拟网格行高 190+12、滚动容器常挂载；唯一 hook `useLibraryAssets`。三栏壳在 `assets/_layout.tsx`（248 | Outlet | Inspector 360），**Inspector 挂壳层**，选中态唯一源 `selectionStore.ts`。
- 令牌单点 `globals.css`；主题纯函数 `theme.ts`；`decorations:false` 不自写缩放边框；写权限加 `capabilities/default.json`；Tauri CSP 拦内联脚本（主题靠 `main.tsx` 的 `applyStoredTheme()`）。

## 其他
- 预览：`packages/preview/resolve.ts` 是唯一格式判定源；新增格式同改 `thumbnail.rs::media_kind` / `path.rs::guess_mime` / `content.rs::content_type_for` / `resolve.ts`。pdf.js worker 用 `?url`，CSP 放 `worker-src 'self' blob:`。
- `packages/ui/src/styles/globals.css` 的 `@source` 相对该文件（`../../../<pkg>/src`；写 `../../../packages/...` 会扫空 → utility 全丢）。
- 导入过滤：`{data_dir}/scan-filter.txt`，default-allow，只剩三条硬判定（内置忽略/4GB/无扩展名）；`ensure_defaults` 只在缺失时播种；**别用 `matched_path_or_any_parents`**（会救回被排除目录内的文件），从根逐段 `matched`。
- 画布对齐 JSON Canvas（type 仅 text|file|link|group），`ConnectionMode.Loose` + `Handle id=side`，`NodeResizer` 只在 `onResizeEnd` 落库；拖拽入库只靠 `onDragDropEvent`（桌面），800ms 去抖。
- 扩展 CRXJS3+Vite8+React19，manifest 唯一源 `manifest.config.ts`，embedded 端口 3000–3010（用户 3000 常驻别占）；回包必须过 `isReply()`，侧栏 6s 看门狗；交付 `pnpm build:ext`。
