# 项目记忆（hdm-assets / MediaForge）

> 功能与实现细节看 `docs/iterations/`（20/23 扩展、27 UI、28 任务中心、31 画板）、`docs/DECISIONS.md`（D-072~087）。本文件只记「不看就会踩坑」的约束。

## 流程与结构
- 任务书 `docs/iterations/`（00 基线 + 01~28）；开工读基线 + 当前迭代。进度 `PROGRESS.md`，取舍 `DECISIONS.md`（ADR 递增不翻案）；实现与文档冲突先改文档。
- 契约唯一源 `crates/api-contract/src/`（路径 `paths.rs`），web 手写 snake_case 镜像；表只加 `000N_*.sql`。
- 现状 01–28 全完成。表演进 `0011`~`0014`（asset_kind / content / capture_kind / attachment_of）均已应用到真实库，不可改。
- **智能合集已整体删除（D-087）**：`smart_collections` 由 `0004_drop_smart_collections.sql` drop（真实库删前 0 行）；`/api/collections*`、`COLLECTION_*_PATH`、`CollectionDTO`、`collectionsApi`、`useCollections`、`CollectionRuleBar`、`describeFilter`、`conditionToFilter`/`mergeFilter`、`pages/assets/collections/`、「存为集合」入口全部不存在。素材容器只有**画布**（`boards` / `board_nodes` / `board_edges`）。`FilterCondition` 属于 `/api/search`，**不要**跟着删。
- 链接与摘录并入 `assets`：路径唯一索引只约束 file，链接按 `source_url` 唯一，摘录正文进 `description`；无收集箱、无已读状态。
- 剪藏配图：`assets.attachment_of` 标内联附件，**可见性只在 `db::VISIBLE_FILTER` 定义一处**（列表 / `search::push_where` / `duplicate.rs` 共用）。只标 `deduped=false` 的新图；启动 `backfill_attachment_marks` 补旧数据；彻底删主素材连带清孤儿附件（宿主行彻底不存在 + 无活素材正文引用，防共用图裂图），软删不动。
- 截图**不新增 AssetKind**，就是 `file` 素材进 `imports_dir()/yyyyMM/`，`capture_kind` 只标来源（新 kind 会丢 `/content`、缩略图、抽色、FTS）。按内容 hash 判重、**不按 source_url**（同页可截多张）。列表 `has_content` 现算（`ASSET_COLUMNS` 一条 CASE，四处共用）。
- 剪藏正文提取在**扩展 content script**（readability + turndown），服务端抓拿不到登录态。`POST /api/assets/clips` 按 `source_url` 幂等补正文不新建；图片走 `import_url` 成独立 file 素材，正文 `mf-asset://<id>` 占位、前端换 `{baseUrl}/api/assets/<id>/content`。`content` 只在详情返回。提不出正文静默退回「只存链接」。

## 服务端硬约束
- 非文件素材（link/text）绕开文件语义：`/content` 415、删源文件与还原缩略图只对 file、还原冲突检查按 kind 分支（空 `file_path` 会误判）。
- 运行时 SQLx `query`/`query_as`；SQLite WAL + busy_timeout=5s + `Db::write()`(Semaphore1) 串行写，**不可重入**，FTS 维护在既有闭包内调 `search::*_in(&pool,…)`，别再调 `reindex_asset`。
- `assets_fts` 普通虚表 + `asset_id UNINDEXED`，禁 `content=''`；unicode61 中文整串一个 token（前缀匹配）。扫描去重先 file_path 再 fast_hash；同 hash 且原路径在盘才算副本；重复检测只认 full_hash。
- 队列可重试失败 `attempts+1/priority-1` 回 pending，不可恢复 failed；启动 `recover_stale_jobs` 计一次尝试；handler 用 `QueryRejection`/`JsonRejection` 收 400/422。搜索排序非法回落默认，条件非法才 400。软删摘 FTS + 删缩略图 + 撤任务；批量单事务 ≤500、提交后 `reindex_assets_in`。
- watcher 回调只 try_send、2s 静默 + 5s flush，按处理时文件是否在判定；永不删源文件；data_dir 双重过滤防缩略图自激。SSE 只承载 `analysis://done|failed`、`watch://changed`；扫描进度 1s 轮询。
- 原始二进制上传路由（`POST /api/assets/screenshots`）**必须单独叠 `DefaultBodyLimit::max(32MB)`**，axum 默认 2MB 先 413。

## 模型 / 语义 / 采集
- CLIP + 文本 `bge-small-zh-v1.5`（512 维 CLS+L2），query 加 BGE 前缀、passage 不加；hf-mirror 替代 huggingface；三引擎 clip/text/subtitle，非法值回落 clip，`similar_to_asset_id` 强制 clip；CLIP 未装时仅 clip 分支 503。向量回填判重只看 pending/running。
- 工具托管 `{data_dir}/tools/<id>/<version>/` + current；worker 每任务解析 MEDIAFORGE_FFMPEG→托管→sidecars→PATH。大文件下载禁总超时（connect_timeout + 60s 无新字节）。yt-dlp 搜索不加 `--flat-playlist`；B 站必须 Referer + 浏览器 UA；暂停杀进程树、恢复 `--continue`、`.part` 断点；`/api/collect*` ≠ `/api/collections*`。
- probe 用 `ffmpeg -i` 解析 stderr，退出码 1 属正常；跳 attached pic；rotation ±90 换宽高；挂 thumbnail 任务失败只 warn；COALESCE 回填。`source_url` 只认 http(s)，`rating` NULL 未评分 / 0 清除。

## 字幕 / ASR
- sidecar `{data_dir}/subtitles/{id}.{lang}.vtt`；`/content` 单段 Range 206 + Content-Range + ETag，CORS 放行 Range/if-none-match/if-range 并 expose CONTENT_RANGE。cue 级不合并；`subtitle_segments_fts` 用 trigram，**<3 字符无 token**，所有词 ≥3 才走 trigram，否则 LIKE。
- yt-dlp 绝对 `-o` 会吃掉 `-P subtitle:` → 视频用 `-P home:DIR` + 相对 `-o`；语言优先级 zh-Hans/zh-CN/zh/zh-Hant/en。软/硬删手动摘字幕 FTS，还原不恢复字幕；播放器自绘浮层，seek 等 loadedmetadata。
- whisper.cpp 包在最近 15 个 release 里找（latest 资产空），exe + DLL 全平铺；`whisper.cpp version: 1.9.6`；转写 16k mono wav + `-l auto -osrt -ovtt`（不加 `-np`）；静音幻觉 "you" → i16 峰值 ≤64 判静音；窗口 ≤12s/≤120 字，embed 在写事务后入队。

## 前端 / 验收环境
- LibraryShell 路由 `/library/index|unused|used|collections/:id`，BrowserRouter；筛选以 URL 为唯一事实源；`/`→`/collect`，库首页 `/index`。虚拟网格固定行高 190+12，滚动容器常挂载；单一 hook `useLibraryAssets`；search/ids 只取 id。React Compiler/oxlint 拦渲染期造组件、effect 内同步 setState。
- web 验收用 `VITE_API_BASE_URL=http://127.0.0.1:<port> pnpm --filter web build` + SPA 静态服务器 + CDP；漏配会静默回同源。跨站导航断 ws → 直接用目标 URL 启动；python websocket-client 要 `suppress_origin=True`；后台标签截图会挂起 → Promise.race 超时 + DOM 几何断言。
- 统一 127.0.0.1（localhost 可能 ::1）；`CARGO_TARGET_DIR=D:/tmp-target` 避 tauri dev 锁；TMP/TEMP 指 C 盘、CARGO_INCREMENTAL=0；端到端前必须 `cargo build -p server`；别用新二进制跑用户真实 Roaming 库。
- **桌面端 dev 白屏两条必查**：① `tauri.conf.json` 的 `devUrl` 必须是 `127.0.0.1:5173`（Vite 只绑 127.0.0.1，写 `localhost` 会解析到 `::1` → `ERR_CONNECTION_REFUSED`）；② 想用 CDP 调试必须**同时**把 `LOCALAPPDATA` 指到临时目录，WebView2 的 UDF 在 `%LOCALAPPDATA%`，只改 `APPDATA` 会复用已有浏览器进程、`--remote-debugging-port` 被忽略。数据隔离用 `APPDATA`（服务端 `default_data_dir()` 读它）。
- UI 骨架（D-082）：三栏 = 左导航 248 / 中网格 / 右详情 360（`AssetDetailDrawer` 是常驻 `aside`，非 `Sheet`；未选中空态，`inspectorOpen` 可折叠，<1180px 自动收起）。设计令牌单点 `packages/ui/src/styles/globals.css`，圆角靠 `button.tsx` 基类。双主题 `theme.ts`(纯函数)+`ThemeProvider.tsx`；卡片 `selected`(批量) 与 `active`(详情预览) 两种描边别混。
- 桌面窗口（D-083）：`decorations: false` + `shadow: true`，tao 自己处理 `WM_NCCALCSIZE`/`WM_NCHITTEST`，**不要自写缩放边框**；`TitleBar.tsx` 36px、`bg-sidebar`、`data-tauri-drag-region="deep"`；写操作权限要显式加到 `capabilities/default.json`（`core:default` 只有读状态）。**Tauri CSP 拦内联脚本** → 主题靠 `main.tsx` 调 `applyStoredTheme()`。**debug 的 `cargo build` 是 dev 构建，webview 走 devUrl 5173，验证前必须先 `pnpm --filter web dev`**；本机沙箱 WebView2 renderer 起不来（白屏 + CDP 超时）→ 加 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--single-process --no-sandbox --disable-gpu"`。

## 画布（迭代 31-32 / D-086~088）
- 节点模型对齐 JSON Canvas：`type` 只四值 `text|file|link|group`，`x/y/width/height` 必存，**不做自动布局**（所以它叫画布，不叫思维导图）。`0005_canvas_nodes.sql` 把 `board_items` 搬迁后 drop。
- `text` 节点**不建素材**（画布独占，避免污染库）；`file|link` 用 `asset_id`；`group` 用 `text` 当标签且 `asset_id` 为 NULL（靠 partial unique index 允许多个 group）。素材软删 → 节点在 SQL 层就被过滤（`LEFT JOIN ... AND a.id IS NOT NULL`）。
- 契约 `BoardNodeDTO.type` 是 `#[serde(rename = "type")]`（对齐 JSON Canvas），本项目唯一用 rename 的字段；改它要同步前端 `BoardNodeDTO.type`。
- **React Flow 13.0.3**：无 `applyNodeChanges`，用 `useNodesState`/`useEdgesState`；四边锚点靠 `ConnectionMode.Loose` + 每边一个 `Handle id=side`（handle id 直接映射 `from_side/to_side`）；尺寸用 `NodeResizer`，只在 `onResizeEnd` 落库。
- **写操作一律不回读详情**：新建走 `addNode`、连线走 `addEdge`、批量导入走 `replaceGraph`（imperative handle）。一旦 invalidate 详情，`fitView` 会把用户摆好的视口重置。只有删节点才重取一次（同步列表视图）。
- 双击空白是自己在 `onPaneClick` 算间隔（React Flow 没有 pane double-click）：`<320ms` + 位移 `<6px`，`screenToFlowPosition` 转画布坐标。新节点带 `data.autoEdit` 直接进编辑态。
- `update_node` 用 `COALESCE(?, col)`：`text=""` 真的清空，NULL 才是不改（PATCH 语义靠这个区分）。
- 画布页 `role="group"` 与内部按钮**不能同名 aria-label**（曾导致 CDP 点不中、屏幕阅读器重复播报）。

## 任务中心（迭代 28 / D-084）
- 五类后台任务（下载/扫描/分析/模型/工具）状态源异构，**服务端聚合**成 `GET /api/tasks`（`assets/tasks.rs`），页面与侧栏角标共用 `["tasks"]` query。**只返回运行中+排队+失败**，已完成留在各业务页。
- 归一化三态 `waiting/running/failed`；`analysis_jobs` 摘要走 `GROUP BY`、明细 `LIMIT 200` + `truncated`。**排序必须 running→failed→pending**（第一版把 failed 放最后，几千条 pending 直接挤出窗口）。该表**没有 `updated_at`**，只能按 `created_at` 排。
- 取消不能让状态机回退：`mark_done`/`handle_failure` 的 UPDATE 必须带 `AND state='running'`，否则 worker 跑完把 `cancelled` 覆盖成 `done`。重试用 `UPDATE OR IGNORE` 避 `idx_jobs_active_unique`。重试只给下载与分析，扫描/模型/工具明确拒绝。
- `ScanRegistry` 只增不减会漏内存：`prune_finished` 每次新扫描清终态（留 8 条）+ `list_active` 只返回 running/failed。
- 前端 `features/tasks/`：有 running/waiting 才 1s 轮询；折叠默认 `failed>0 || (running>0 && items<=30)`，用户点开后 `overrides` 优先、**轮询不重置**。角标 failed>0 显红色失败数，否则进行中+排队数。分析任务无连续进度，只显示「第 N/M 次尝试」。

## 拖拽入库（迭代 29 / D-085）
- **服务端零改动**：`ScanRequest.paths` 允许文件与目录混传，`collect_files` 有 `is_file()` 分支。拖拽只是 `useScan().startScan` 的又一个入口（原地索引，不复制进库）。
- 桌面端**只能**用 `getCurrentWebview().onDragDropEvent`：`dragDropEnabled: true`（已在 `tauri.conf.json` 显式声明）时 OS 拖拽由 Rust 接管，网页收不到 HTML5 `drop` 且拿不到真实路径。`enter` 就带 `paths`（可做预览），`over` 只有 position。
- 浏览器端拿不到路径 → 只出遮罩 + 提示需桌面端，**不要**引入上传接口。判定 `dataTransfer.types.includes("Files")`，与内部拖拽 `HDM_ASSET_IDS_MIME` 互不干扰。
- 遮罩必须 `pointer-events-none`（否则吃掉 drop）；挂 `LibraryShell` 最外层覆盖全窗。扫描中再拖入要拒绝（`useScan` 是单状态机，第二个 scan_id 会顶掉第一个），800ms 去抖。
- 任务角标**不能靠「有活跃任务才轮询」**：迭代 28 第一版空闲时 `refetchInterval` 返回 `false`，空闲启动后角标永不更新。现为空闲 5s + `refetchIntervalInBackground: false`，`startScan` 成功后立即 invalidate `["tasks"]`。

## 浏览器扩展（D-072~081，细节见迭代 20/23）
- 栈：CRXJS 3 + Vite 8 + React 19；manifest 唯一源 `manifest.config.ts`，禁手写 `rollupOptions.input`；host_permissions 编译期推导，换端口重 build。embedded 端口 3000–3010（11 次），validate 后立刻 bind；用户 3000 常驻服务别占别杀。
- 嗅探：外层链接 > srcset 最大候选 > data-src > img[src] 兜底 > currentSrc；`naturalWidth` 在 srcset 下是 CSS 像素。AVIF/HEIC 只预览不入库（回退 WebP/JPEG）；后缀正则要放行 `jpg@672w_378h_1c_!...` 这类 `@...` 尾缀。MV3 SW 空闲 30s 回收、webRequest 唤不醒 → 首屏靠 performance + `collector.ts`(document_start+all_frames) 唤醒。合并键 `kind|canonicalUrl`，优先级 dom > network > performance，体积不取 max。
- 补漏：只有 `status==="loading"` 才清网络表（SPA `pushState` 不清）；`onHeadersReceived` + `onResponseStarted` 双听按 `requestId` 去重；Shadow DOM 递归（≤3 层）；`.ts`/`.m4s` 只有先见过 m3u8/mpd 才算分片。类型判定统一 `shared/media.ts`；`frameId===0` 只对 image。记录带 `pageUrl` 且 `persist()` 必须先 `await ready()`。
- 筛选：`matchesFilter` 对 `width/size === null` **跳过比较**（保留条目）；分辨率按短边。尺寸回填取 `naturalWidth`/`videoWidth`（封面尺寸不能代替），按 `sniffKey` 存渲染层叠加、**不写回** `MediaItem`。
- 请求头透传（D-073）：`onSendHeaders` + 字面量 `"extraHeaders"`（不能用 enum 对象）抓 cookie/referer/UA，**只存 SW 内存**、5 分钟 TTL；查头用 `thumbnailUrl ?? url`。服务端校验 CR/LF 与长度，Cookie/Referer 只在首 host 用、跨站重定向卸掉。
- **回包（D-076）**：`chrome.*.sendMessage` 找不到接收方 → reject；**监听器在但没人 `sendResponse` → resolve(undefined)**。所有回包必须过 `client.ts` 的 `isReply()`，否则 `.then` 里 `reply.ok` 抛 TypeError → 侧栏永久骨架屏。
- **骨架屏（D-077）**：扩展 reload 后未关的侧栏是**孤儿上下文**，`chrome.windows.getCurrent()`/`tabs.query()` 不回包也不报错 → `sync()` 卡死。`resolveTargetTab(1500)` 返回 `{tab,reason}`，UI 给「重新载入侧栏」；App 加 6s 看门狗。
- 解析链：`MESSAGE.probe` → `api.ts::probeUrl`（补 Referer/Cookie/UA，40s）→ `client.ts::requestProbe`（**不要**套 2.5s withTimeout）；服务端 probe 5 分钟缓存。`format_id` 白名单 `[A-Za-z0-9._+-]`、不许 `-` 开头，选择器 `{id}/bv*+ba/b` 兜底；`dragover` 必须无条件 `preventDefault`。
- 解析面板（D-081）：结果**累积成历史**（`url` 主键、上限 12、同地址刷新置顶），模块级 store + `useSyncExternalStore`；并发解析各带 `seq` 按 `url+seq` 匹配。**当前页拖不进来**，必须有显式「解析本页」按钮。
- **验收坑**：自动化必须 `--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked`（Chrome 137+ 禁 `--load-extension`），`/json/list` 字段是 `id`。Edge 窗口最小宽约 493px，窄屏必须 `Emulation.setDeviceMetricsOverride`。侧栏 CDP 验收要把 **`src/sidepanel/index.html`** 开成标签页（写 `sidepanel/index.html` 会 404）、同窗口另开测试页并 `Target.activateTarget` 它。`build -- --outDir dist-smoke` **不生效**、`pnpm dev:ext` **也会改写 `dist`**（面板只是 5174 加载页），验收/交付一律 `pnpm build:ext` 且不带 `VITE_API_BASE_URL`。用户在 **Edge 155** 验收，扩展 id 与解包路径绑定。隔离验收：3065 + 独立 data_dir + 扩展 3060 区间，每次换空目录。`has_thumbnail`/`color_dominant` 异步结算，断言前轮询。CDP 驱动遮罩这类异步 DOM 必须先轮询等出现再发鼠标事件（`mf-ext/verify_region.mjs`）。
