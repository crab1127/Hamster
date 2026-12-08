# 项目记忆（hdm-assets / MediaForge）

## 流程与结构
- 任务书 `docs/iterations/`（00 基线 + 01~22）；开工读基线 + 当前迭代；进度 `PROGRESS.md`，取舍 `DECISIONS.md`（ADR 递增不翻案）；实现与文档冲突先改文档。契约唯一源 `crates/api-contract/src/`（路径 `paths.rs`），web 手写 snake_case 镜像；表只加 `000N_*.sql`。
- 现状：01–23 全部完成；迭代 20 验收 8 项全覆盖（#2 真 web 5 条、#4 B 站真视频、#8 250 图压测）；迭代 23 见 D-078/079/080。
- 任务书 `docs/iterations/`（00 基线 + 01~25）；开工读基线 + 当前迭代；进度 `PROGRESS.md`，取舍 `DECISIONS.md`（ADR 递增不翻案）；实现与文档冲突先改文档。契约唯一源 `crates/api-contract/src/`（路径 `paths.rs`），web 手写 snake_case 镜像；表只加 `000N_*.sql`。
- 现状：01–26 全部完成；迭代 20 验收 8 项全覆盖（#2 真 web 5 条、#4 B 站真视频、#8 250 图压测）。迭代 23 把链接与摘录并入 `assets`：`asset_kind` file/link/text（`0011_asset_links.sql`，已应用于真实库不可改）；路径唯一索引只约束 file，链接按 `source_url` 唯一，摘录正文进 `description`。无收集箱、无已读状态。迭代 24 加 `assets.content`（`0012_web_clips.sql`，已应用）存剪藏 markdown，`assets_fts` 重建加 content 列。迭代 25 加 `assets.capture_kind`（`0013_screenshots.sql`，已应用，page/region/NULL）。
- 剪藏配图（D-078）：`assets.attachment_of`（`0014_clip_attachments.sql`，已应用）标内联附件，**可见性只在 `db::VISIBLE_FILTER` 定义一处**，列表 / `search::push_where` / `duplicate.rs` 共用。只标 `deduped=false` 的新图（命中已有素材不动归属）；启动期 `backfill_attachment_marks` 补旧数据；彻底删除主素材连带清孤儿附件（宿主行彻底不存在 + 无活素材正文引用，防共用图裂图），软删不动。
- 截图（D-076/D-077）：**不新增 AssetKind**，截图就是 `file` 素材进 `imports_dir()/yyyyMM/`，`capture_kind` 只标来源（新 kind 会丢 `/content`、缩略图、抽色、FTS）。`POST /api/assets/screenshots` 原始 PNG 走 body + 元信息走 query，**该路由必须单独叠 `DefaultBodyLimit::max(32MB)`**（axum 默认 2MB 先 413）。按内容 hash 判重、**不按 source_url**（同页可截多张）。扩展整页＝逐屏 `captureVisibleTab` + OffscreenCanvas，隐藏 fixed/sticky、屏间 550ms、贴图基准用实际 `scrollY`、上限 30000px；区域＝先拍帧再铺遮罩，松手后不落地（D-079）：8 把手缩放 + 框内拖动移位 + 确认/Enter/双击，Esc 取消，调整期间必须锁 wheel/touchmove 与空格方向键（那一帧已冻结）。列表 `has_content` 现算（`ASSET_COLUMNS` 一条 CASE，四处共用）。
- 剪藏：正文提取在**扩展 content script**（readability + turndown），服务端 HTTP 抓拿不到登录态。`POST /api/assets/clips` 按 `source_url` 幂等补正文不新建；图片走 `import_url` 成独立 file 素材，正文里 `mf-asset://<id>` 占位、前端渲染换成 `{baseUrl}/api/assets/<id>/content`。`content` 只在详情返回，列表不带。提不出正文静默退回「只存链接」。page 右键第一项是剪藏，yt-dlp 入口叫「下载本页音视频」（普通网页必 Unsupported URL）。

## 服务端硬约束
- 非文件素材（link/text）要绕开文件语义：`/content` 415、删源文件与还原缩略图只对 file、还原冲突检查按 kind 分支（空 `file_path` 会误判）。
- 运行时 SQLx `query`/`query_as`；SQLite WAL + busy_timeout=5s + `Db::write()`(Semaphore1) 串行写，**不可重入**，FTS 维护在既有闭包内调 `search::*_in(&pool,…)`，别再调 `reindex_asset`。
- `assets_fts` 普通虚表 + `asset_id UNINDEXED`，禁 `content=''`；unicode61 中文整串一个 token（前缀匹配）。扫描去重先 file_path 再 fast_hash；同 hash 且原路径在盘才算副本；重复检测只认 full_hash。
- 队列可重试失败 `attempts+1/priority-1` 回 pending，不可恢复 failed；启动 `recover_stale_jobs` 计一次尝试；handler 用 `QueryRejection`/`JsonRejection` 收 400/422。搜索排序非法回落默认，条件非法才 400。软删摘 FTS + 删缩略图 + 撤任务；批量单事务 ≤500、提交后 `reindex_assets_in`。
- watcher 回调只 try_send、2s 静默 + 5s flush，按处理时文件是否在判定；永不删源文件；data_dir 双重过滤防缩略图自激。SSE 只承载 `analysis://done|failed`、`watch://changed`；扫描进度 1s 轮询。

## 模型 / 语义 / 采集
- CLIP + 文本 `bge-small-zh-v1.5`（512 维 CLS+L2），query 加 BGE 前缀、passage 不加；hf-mirror 替代 huggingface；三引擎 clip/text/subtitle，非法值回落 clip，`similar_to_asset_id` 强制 clip；CLIP 未装时仅 clip 分支 503。向量回填判重只看 pending/running。
- 工具托管 `{data_dir}/tools/<id>/<version>/` + current；worker 每任务解析 MEDIAFORGE_FFMPEG→托管→sidecars→PATH。大文件下载禁总超时（connect_timeout + 60s 无新字节）。yt-dlp 搜索不加 `--flat-playlist`；B 站必须 Referer + 浏览器 UA；暂停杀进程树、恢复 `--continue`、`.part` 断点；`/api/collect*` ≠ `/api/collections*`。
- probe 用 `ffmpeg -i` 解析 stderr，退出码 1 属正常；跳 attached pic；rotation ±90 换宽高；挂 thumbnail 任务失败只 warn；COALESCE 回填。`source_url` 只认 http(s)，`rating` NULL 未评分 / 0 清除。

## 字幕 / ASR
- sidecar `{data_dir}/subtitles/{id}.{lang}.vtt`；`/content` 单段 Range 206 + Content-Range + ETag，CORS 放行 Range/if-none-match/if-range 并 expose CONTENT_RANGE。cue 级不合并；`subtitle_segments_fts` 用 trigram，**<3 字符无 token**，所有词 ≥3 才走 trigram，否则 LIKE。
- yt-dlp 绝对 `-o` 会吃掉 `-P subtitle:` → 视频用 `-P home:DIR` + 相对 `-o`；语言优先级 zh-Hans/zh-CN/zh/zh-Hant/en。软/硬删手动摘字幕 FTS，还原不恢复字幕；播放器自绘浮层，seek 等 loadedmetadata。
- whisper.cpp 包在最近 15 个 release 里找（latest 资产空），exe + DLL 全平铺；`whisper.cpp version: 1.9.6`；转写 16k mono wav + `-l auto -osrt -ovtt`（不加 `-np`）；静音幻觉 "you" → i16 峰值 ≤64 判静音；窗口 ≤12s/≤120 字，embed 在写事务后入队；engine=subtitle 窗口分按 asset 取 max。

## 前端 / 验收环境
- LibraryShell 路由 `/library/index|unused|used|collections/:id`，BrowserRouter；筛选以 URL 为唯一事实源；`/`→`/collect`，库首页 `/index`。虚拟网格固定行高 190+12，滚动容器常挂载；单一 hook `useLibraryAssets`；search/ids 只取 id。React Compiler/oxlint 拦渲染期造组件、effect 内同步 setState。
- web 验收用 `VITE_API_BASE_URL=http://127.0.0.1:<port> pnpm --filter web build` + SPA 静态服务器 + CDP；漏配会静默回同源。脚本在 `mf-demo/`、`/tmp/mf-ext/`；跨站导航断 ws → 直接用目标 URL 启动；python websocket-client 要 `suppress_origin=True`；后台标签截图会挂起 → Promise.race 超时 + DOM 几何断言。
- 统一 127.0.0.1（localhost 可能 ::1）；`CARGO_TARGET_DIR=D:/tmp-target` 避 tauri dev 锁；TMP/TEMP 指 C 盘、CARGO_INCREMENTAL=0；端到端前必须 `cargo build -p server`；别用新二进制跑用户真实 Roaming 库。

## 浏览器扩展（迭代 20）
- CRXJS 3 + Vite 8 + React 19；manifest 唯一源 `manifest.config.ts`，禁手写 `rollupOptions.input`；dev server 5174；host_permissions 编译期推导，换端口重 build。
- 服务端 embedded 端口 3000–3010（11 次），validate 后立刻 bind；扩展并行探测 + storage 记忆；用户 3000 常驻服务别占别杀。
- DOM 嗅探优先级 外层链接 > srcset 最大候选 > data-src > img[src] 兜底 > currentSrc；`naturalWidth` 在 srcset 下是 CSS 像素。`<picture>` 的 AVIF 候选只做预览、不入库，入库回退 WebP/JPEG（D-072）；图片后缀正则放行 `jpg@672w_378h_1c_!web-home-common-cover` 这类 `@...` 尾缀。MV3 SW 空闲 30s 回收，webRequest 唤不醒 → 首屏靠 performance，侧栏期间 keepalive；合并键 `kind|canonicalUrl`，优先级 dom > network > performance，体积不取 max。
- 入库只在 service worker 发：图片 `POST /api/import/url` 并发 3 + 状态机（deduped 正常），音视频 `POST /api/collect/tasks` + 2s 轮询，网页 `POST /api/assets/clips`（剪藏，超时同 import 45s）；右键菜单 onInstalled 时 `removeAll` 重建，清单写 storage.local。
- 请求头透传（D-073）：`onSendHeaders` + 字面量 `"extraHeaders"`（不能用 enum 对象）抓 cookie/referer/UA，**只存 SW 内存**、5 分钟 TTL；查头要用 `thumbnailUrl ?? url`（浏览器实际加载的 AVIF，不是入库的 WebP）。服务端校验 CR/LF 与长度，Cookie/Referer 只在首 host 用、跨站重定向卸掉；只覆盖图片 import。
<<<<<<< HEAD
- 隔离验收：3065 + 独立 data_dir + 扩展 3060 区间 + web 指向 3065，每次换空目录，之后恢复两个生产 dist。`has_thumbnail`/`color_dominant` 异步结算，断言前轮询两者；缩略图 URL `/api/assets/{id}/thumbnail?size=medium`；picsum 302 后原址与 CDN 直链按内容哈希判重。
- 嗅探补齐（D-074）：类型判定统一 `shared/media.ts` 的 `kindFromRequest`/`kindFromResource`；`frameId===0` 只对 image、media/xhr 全帧；`content/collector.ts`(document_start+all_frames) 持续上报 performance 并唤醒 worker；侧栏 2s 轮询快照；记录带 `pageUrl` 且 `persist()` 必须先 `await ready()`（否则覆盖旧镜像）。
- 入口（D-075）：popup 下线，action 不写 `default_popup`，`sidePanel.setPanelBehavior({openPanelOnActionClick:true})` 在 worker 顶层 + onInstalled + onStartup 三处设；`pageMedia` 协议与 `src/popup/` 已删；「最近入库」记录保留，侧栏挂载时拉一次 recent 顺带清角标。自动化验证必须用 `--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked`（Chrome 137+ 禁了 `--load-extension`），`/json/list` 的字段是 `id` 不是 `targetId`。
- 回包（D-076）：`chrome.*.sendMessage` 找不到接收方 → reject；**监听器在但没人 `sendResponse` → resolve(undefined)**（扩展重载后在旧页面发消息就是这种）。所有回包必须过 `client.ts` 的 `isReply()`，否则 `.then` 里 `reply.ok` 抛 TypeError、`setSnapshot` 不执行 → 侧栏永久骨架屏。另加 2.5s `withTimeout` + `Promise.all` 的 `.catch` + 错误态「刷新页面」（`tabs.reload` 后 `onUpdated complete` 自动重嗅探）。
- 骨架屏（D-077）：扩展 reload 后未关的侧栏是**孤儿上下文**，`chrome.windows.getCurrent()`/`tabs.query()` 的 Promise 不回包也不报错 → `sync()` 卡死、骨架屏永不结束且无错可看。`resolveTargetTab(1500)` 返回 `{tab,reason:"ok"|"none"|"timeout"}`，UI 给「重新载入侧栏」(`location.reload()`)；App 加 6s 看门狗（`WATCHDOG_MS`，正常最慢 2.5s）。**`pnpm dev:ext` 会把 `dist` 改写成 CRXJS dev 产物**（面板只是 `localhost:5174/@crx/dev-ready` 加载页，连不上就永远转），交付/验收一律 `pnpm build:ext` 生产包；用户实际在 **Edge 155** 上验收，扩展 id 与解包路径绑定。

## 浏览器扩展（迭代 23 / D-078~081）
- 嗅探补漏：只有 `status==="loading"` 才清网络表（SPA `pushState` 不清），`getNetworkSnapshot` 逐条比 `pageUrl`；`onHeadersReceived` + `onResponseStarted` 双听按 `requestId` 去重；Shadow DOM 递归（深度 ≤3 / 元素 ≤4000）；AVIF/HEIC 列出但 `importable=false`（顶部「不可入库」+ 按钮 disabled）；`.ts`/`.m4s` 只有先见过 m3u8/mpd 才算分片。
- 筛选：`matchesFilter` 对 `width/size === null` **跳过比较**（保留条目，不归组不丢弃）；分辨率按短边；`MediaFilter` 里 `resolution/size` 各有 `custom` 档配 `minEdge/minSize`。
- 尺寸回填：`<img onLoad>` 取 `naturalWidth`、无封面视频 `<video preload=metadata>` 取 `videoWidth`（封面尺寸不能代替）；回填值按 `sniffKey` 存 App 渲染层叠加，**不写回** `MediaItem`。
- 解析链：`MESSAGE.probe` → `background/api.ts::probeUrl`（补 Referer/Cookie/UA，40s）→ `shared/client.ts::requestProbe`（**不要**套 2.5s withTimeout）；服务端 `probe` 5 分钟缓存，`cached=true` 时 `elapsed_ms=0`；`format_id` 白名单 `[A-Za-z0-9._+-]`、不许 `-` 开头，选择器 `{id}/bv*+ba/b` 兜底；`dragover` 必须无条件 `preventDefault`，否则侧栏被导航走。
- 验收坑：Edge 窗口最小宽度约 493px，量窄屏必须用 `Emulation.setDeviceMetricsOverride`（实测 320/360/480/640 → 2/2/3/4 列）；侧栏 CDP 验收要把 **`src/sidepanel/index.html`**（CRXJS 保留源路径，manifest `side_panel.default_path` 就是这个；写 `sidepanel/index.html` 会 404）开成标签页、同窗口另开测试页并 `Target.activateTarget` 它（侧栏留后台），`resolveTargetTab` 才会指向可嗅探页；`pnpm --filter browser-extension build -- --outDir dist-smoke` **不生效**，会覆盖生产 `dist`，验收后必须不带 `VITE_API_BASE_URL` 重跑并确认 manifest 无临时端口。
- 解析面板（D-081）：结果**累积成历史**（`ProbeEntry[]`，`url` 主键、最新在前、上限 12、同地址刷新置顶、每条独立 `selector`/`referer`），状态放模块级 store + `useSyncExternalStore`（切到嗅探再切回不丢）；并发解析各带 `seq` 按 `url+seq` 匹配回包。**当前页拖不进来**（拖拽只能拖页面元素），必须有显式「解析本页」按钮（secondary，读不到 tab 地址时 disabled）。失败条目保留 + 重试，别静默删。
=======
- CDP 驱动动态 UI 时，遮罩这类「消息触发的异步 DOM」必须先轮询等出现再发鼠标事件，否则第一批事件全丢（脚本 `mf-ext/verify_region.mjs`）。隔离验收：3065 + 独立 data_dir + 扩展 3060 区间 + web 指向 3065，每次换空目录，之后恢复两个生产 dist。`has_thumbnail`/`color_dominant` 异步结算，断言前轮询两者；缩略图 URL `/api/assets/{id}/thumbnail?size=medium`；picsum 302 后原址与 CDN 直链按内容哈希判重。
>>>>>>> 6ef4cf86526de37841f745c04e4482039f6e6648
