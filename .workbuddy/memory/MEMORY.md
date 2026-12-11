# 项目记忆（hdm-assets / MediaForge）

> 细节看 `docs/iterations/`、`docs/DECISIONS.md`（ADR 递增不翻案）、`PROGRESS.md`；实现与文档冲突先改文档。这里只记不看会踩坑的约束。

## 流程 / 数据
- 契约唯一源 `crates/api-contract/src/`，web 手写 snake_case 镜像；表只加 `000N_*.sql`。表演进 `0011`~`0014` 已应用真实库，不可改。01–28 已完。
- **migration 按文件字节 SHA-384 校验**：CRLF/LF 变化会报 `migration N was previously applied but has been modified`；`0002` 踩过两次。`.gitattributes` 已强制 `apps/server/migrations/*.sql` 走 LF，编辑后核对 sha384/git blob。验证用 `MEDIAFORGE_DB_PATH` + `HDM_SERVER_PORT` + 副本，绝不用新二进制跑真实 Roaming 库。
- **未分类 `/assets/unclassified`** = 可见素材中「无任何标签」且「未加入任何虚拟文件夹」且「文件不在任何 watch_roots 真实根及其子目录」。契约字段 `unclassified`（兼容旧名 `untagged`）；`prepare_filter` 从 watch_roots 生成已转义 LIKE 前缀（**必须拼 `%`**），`push_where` 用三个 `NOT EXISTS/NOT LIKE`；`search/ids` 共用 WHERE。与 `tags`/`virtual_folder_id` 互斥，`path_prefix` 可叠加。
- 智能合集已整体删除（D-087）：`smart_collections` 由 `0004` drop；`/api/collections*`、`collectionsApi` 等全部不存在。素材容器只有画布。链接/摘录并入 `assets`，无收集箱和已读态。
- 剪藏配图：`assets.attachment_of` 标内联附件，可见性只在 `db::VISIBLE_FILTER` 一处定义；只标 `deduped=false` 新图，启动补旧数据；彻底删主素材才清孤儿附件。截图不新增 AssetKind，按内容 hash 判重，存 `imports_dir()/yyyyMM/`，`capture_kind` 仅标来源。剪藏正文由扩展 readability+turndown 提取，服务端 `POST /api/assets/clips` 按 `source_url` 幂等补正文；图片成独立 file 素材，正文用 `mf-asset://<id>` 占位。

## 服务端
- 非文件素材（link/text）绕开文件语义：`/content` 415、删源文件/还原缩略图仅 file、还原冲突按 kind 分支（空 `file_path` 会误判）。
- 运行时 SQLx；SQLite WAL + busy_timeout=5s + `Db::write()` 串行写不可重入；FTS 维护在既有闭包内调 `search::*_in(&pool,…)`，别再调 `reindex_asset`。`assets_fts` 普通虚表、`asset_id UNINDEXED`、禁 `content=''`；unicode61 中文整串一个 token。扫描去重先 file_path 再 fast_hash，重复检测只认 full_hash。
- 队列可重试失败 `attempts+1/priority-1` 回 pending；不可恢复 failed。搜索排序非法回落默认，条件非法才 400。软删摘 FTS + 删缩略图 + 撤任务；批量单事务 ≤500，提交后 `reindex_assets_in`。
- watcher 只 try_send + 2s 静默/5s flush，按处理时文件是否在判定；永不删源文件；data_dir 双重过滤防自激。SSE 只载 `analysis://done|failed`、`watch://changed`；扫描进度 1s 轮询。
- 原始二进制上传 `POST /api/assets/screenshots` 必须单独叠 `DefaultBodyLimit::max(32MB)`。
- CLIP + 文本 `bge-small-zh-v1.5`（512 维 CLS+L2），query 加 BGE 前缀、passage 不加；hf-mirror 替代 huggingface；三引擎 clip/text/subtitle，非法回落 clip，`similar_to_asset_id` 强制 clip；CLIP 未装时仅 clip 分支 503。
- 工具托管 `{data_dir}/tools/<id>/<version>/`；大文件下载禁总超时（connect_timeout + 60s 无新字节）；yt-dlp 搜索不加 `--flat-playlist`，B 站要 Referer + 浏览器 UA；暂停杀进程树、恢复 `--continue`。`/api/collect*` ≠ `/api/collections*`。
- probe 用 `ffmpeg -i` 解析 stderr，退出码 1 正常；跳 attached pic；rotation ±90 换宽高。`source_url` 只认 http(s)，`rating` NULL 未评分 / 0 清除。
- sidecar `{data_dir}/subtitles/{id}.{lang}.vtt`；`/content` 单段 Range 206 + Content-Range + ETag，CORS 放行 Range 系列头。`subtitle_segments_fts` 用 trigram，<3 字符无 token，全词 ≥3 才走 trigram。yt-dlp 视频用 `-P home:DIR` + 相对 `-o`（绝对 `-o` 吃掉 `-P subtitle:`）；字幕优先级 zh-Hans/zh-CN/zh/zh-Hant/en。whisper.cpp 从最近 15 个 release 找，16k mono wav + `-l auto -osrt -ovtt`，静音 i16 峰值 ≤64，窗口 ≤12s/≤120 字。

## 前端 / 验收
- LibraryShell（`/library/index|unused|used|collections/:id`）与 assets 页；BrowserRouter；筛选以 URL 为唯一事实源；`/`→`/collect`。虚拟网格固定行高 190+12，滚动容器常挂载；单一 hook `useLibraryAssets`，search/ids 只取 id。React Compiler/oxlint 拦渲染期造组件、effect 内同步 setState。
- 路由随 `pages/assets/**` 自动发现，新增页面即新增路由。web 验收用 `VITE_API_BASE_URL=http://127.0.0.1:<port> pnpm --filter web build` + SPA 静态服务器 + CDP；漏配静默回同源。统一 127.0.0.1（localhost 可能 ::1）；`CARGO_TARGET_DIR=D:/tmp-target`；TMP/TEMP 指 C 盘、CARGO_INCREMENTAL=0；端到端前必须 `cargo build -p server`。
- 桌面 dev 白屏：① `devUrl` 必须 `127.0.0.1:5173`；② CDP 调试必须同时把 `LOCALAPPDATA` 指临时目录；数据隔离用 `APPDATA`。debug `cargo build` 走 devUrl，验证前先 `pnpm --filter web dev`；沙箱 renderer 加 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--single-process --no-sandbox --disable-gpu"`。
- 素材模块三栏壳在 `assets/_layout.tsx`（sidebar 248 | `<Outlet/>` | Inspector 360）：**Inspector 必须挂壳层**，挂视图里会随子路由卸载；选中态唯一源 `selectionStore.ts`（zustand，只放 UI 态，数据仍归 React Query）。
- UI 骨架：三栏 = 左 248 / 中网格 / 右详情 360；`AssetDetailDrawer` 常驻 `aside`；设计令牌单点 `globals.css`；双主题纯函数 `theme.ts`；卡片 `selected`(批量) 与 `active`(详情预览) 别混。桌面窗口 `decorations:false`+`shadow:true`，不要自写缩放边框；写权限显式加 `capabilities/default.json`；Tauri CSP 拦内联脚本，主题靠 `main.tsx` 调 `applyStoredTheme()`。默认右键上下文菜单**只在主界面**禁用：`main.tsx` 给 `document` 加 `contextmenu` 监听；嵌入式/OAuth webview 不禁用（用户明确要求）。
- 任务中心：`GET /api/tasks` 服务端聚合运行状态，只返回运行中/排队/失败；排序必须 running→failed→pending；`analysis_jobs` 无 `updated_at`。取消不能回退，UPDATE 必须带 `AND state='running'`；重试只给下载与分析。前端有 running/waiting 才 1s 轮询，空闲 5s 保底，用户展开后 `overrides` 优先。
- **已知失败**：`cargo test -p server` 中 `assets::analysis::tests` 11 条挂（job 停 pending），干净基线 `4d966f0` 复现，非改动引入。

## 预览
- `packages/preview` 独立包：`resolve.ts` 是**唯一格式判定源**（mime 优先、扩展名兜底），viewer 全 `React.lazy`；web 只经 `previewAsset.ts` 转换。`<PreviewHost>` 是双击后的**主区覆盖层**（左右栏保留，`previewId` 独立于 `target`）；`<PreviewBody>` 是抽出来的纯内容层，右侧 Inspector 顶部复用同一批 viewer，不带工具栏/快捷键/全屏壳。色彩空间永久不做。
- 准入与能力已解耦（迭代 35）：任何有扩展名的文件都能入库（只受导入过滤规则限制），但「有没有缩略图/能不能预览」仍看扩展名清单。新增格式支持要同时改 `thumbnail.rs` 的 `media_kind` / `path.rs::guess_mime` / `content.rs::content_type_for` / `packages/preview/src/resolve.ts`，漏一处就只是「入库了但看不了」。`DOCUMENT_EXTENSIONS` 已在迭代 37 删除。
- **`packages/ui/src/styles/globals.css` 的 `@source` 是相对该文件**：到 `packages/` 只需 `../../../<pkg>/src`，别写 `../../../packages/...`（扫空 → 新包 utility 类全丢，界面无深色底）。
- pdf.js worker 用 `?url` 引入；Tauri CSP 必须放 `worker-src 'self' blob:`（dev/prod 都改），否则降级路径碰 eval 直接崩。

## 文件类型图标（迭代 36）
- 图标集在 `apps/web/public/file-icon/`（freedesktop 命名，`mimetypes/` 134 个 SVG + `aliases.json`）。`scripts/gen-file-icon-map.mjs` 生成 `src/lib/fileIconMap.generated.ts`（134 名 / 71 别名 / 146 扩展名），换图标包重跑；手工表写错图标名生成期就抛错。图标在 public 下不进 bundle，CSP 的 `img-src 'self'` 已放行。
- `lib/fileIcon.ts` 查找顺序：**扩展名优先** → mime 直转 → alias → `application-x-generic`。扩展名优先是因为迭代 35 后未知格式 `mime_type=null`，且服务端 mime 与 freedesktop 命名不一致（`audio/wav` 要 `audio-vnd.wave`）。
- `components/FileIcon.tsx` 无 state：onError 直接改 `img.src` 兜底，`key` 随 URL 变化重挂（换素材时重新尝试）。接了 7 处无缩略图占位；link/text 的 Globe2/摘录、缩略图坏了的 ImageOff、画布节点类型图标、回收站 Inspector 的 Trash2 都保持不动。
- 迭代 37 已删 `hasRealThumbnail`：真实缩略图只认图片/视频/音频，前端直接用 `asset.has_thumbnail`；服务端 `MediaKind::Other` 直接 fatal，不再写占位 WebP。启动只保留 embed/text/metadata 三项持续回填，FTS/附件/颜色一次性回填已删。
- **Edit 工具在 Windows 会写 CRLF**：大批量改源码后先跑 `git diff --stat`，若出现整文件 diff 就把改动文件归一回 LF（本项目源码/文档统一 LF；migrations 有 `.gitattributes` 强制 LF，SHA-384 校验绝不能改行尾）。

## 导入过滤 / 准入（迭代 34–35）
- 规则在 `{data_dir}/scan-filter.txt`（gitignore 语法、无 migration、一套规则相对每个扫描根各自生效）。`scan_filter.rs` 提供 `ScanFilter`（读写/校验/播种）+ `CompiledFilter`（按 root 编译并缓存）。
- **准入是 default-allow（迭代 35，D-089）**：唯一的准入控制就是这份规则。扩展名白名单**已删除**（`scanner::is_supported_extension` 不存在），`thumbnail::*_EXTENSIONS` 降级为能力声明，只决定缩略图/色彩/embed/预览，不决定能否入库；`DOCUMENT_EXTENSIONS`/`is_document_extension` 与 `placeholder()` 已在迭代 37 删除。代码里只剩三条硬判定：内置忽略、4GB 上限、**无扩展名**（`scanner::is_admissible`，gitignore 表达不了）。
- **`ensure_defaults` 不可省**：只在规则文件缺失时播种，否则空规则=全放行；文件一旦存在（含用户主动清空的空文件）一律不动。`LEGACY_DEFAULT_RULES_34` 升级路径已在迭代 37 删除。默认规则是安全网，改它等于改准入面。
- **别用 `matched_path_or_any_parents`**：它会让 `!` 救回被排除目录内的文件（与 git 相反）。必须从根往下逐段 `matched`，目录命中即整棵子树判负。
- 生效四处：单文件入口、`WalkDir::filter_entry` 剪枝、`watcher::is_watchable`、编译缓存；内置 `.`/`~`/Thumbs.db 走 `is_builtin_ignored` 不可关闭。
- 计数拆开：`ScanStatusResponse` 的 `inserted`/`filtered`（规则拦）/`skipped`（无扩展名·超限·读失败）必须分别报；`scanned` 是处理数，别当入库数用。`filter_entry` 里被剪的**文件**用 `Cell` 计数（闭包比循环体活得长，直接借用会打架），目录不计数。
- 未知格式只入 `hash_full`，不入 `thumbnail`（`thumbnail::has_thumbnail_source`），否则成批占位 WebP 白烧磁盘。
- `GET/PUT /api/scan-filter`，PUT 语法错误只回 `warnings[{line,message}]` 不阻断保存，成功后重启 watcher。
- **新增 HTTP 方法必须同步 `router.rs` 的 `allow_methods` 手写列表**：漏了 PUT 时浏览器预检静默失败，表现为「点保存完全没反应」。

## 画布 / 拖拽 / 扩展
- 画布节点对齐 JSON Canvas，`type` 仅 text|file|link|group，x/y/width/height 必存、不自动布局。text 节点不建素材；file/link 用 asset_id；group 用 text 当标签且 asset_id NULL。React Flow 13 用 `useNodesState/useEdgesState`，四边锚点靠 `ConnectionMode.Loose` + `Handle id=side`，`NodeResizer` 只在 `onResizeEnd` 落库。写操作一律不回读详情（addNode/addEdge/replaceGraph），只有删节点才重取。双击空白靠 `onPaneClick` 自算 `<320ms` + 位移 `<6px`。`update_node` 用 `COALESCE`：空串真清空，NULL 才不改。画布页 `role="group"` 与内部按钮不能同名 aria-label。
- 拖拽入库服务端零改动：`ScanRequest.paths` 混传文件/目录。桌面只能用 `getCurrentWebview().onDragDropEvent`，`enter` 带路径、`over` 仅位置；浏览器只提示需桌面端。遮罩 `pointer-events-none`，扫描中拒绝再拖，800ms 去抖。
- 扩展栈 CRXJS3+Vite8+React19；manifest 唯一源 `manifest.config.ts`，host_permissions 编译期推导。embedded 端口 3000–3010，用户 3000 常驻服务别占别杀。嗅探优先级：外层链接 > srcset 最大候选 > data-src > img[src] > currentSrc；AVIF/HEIC 只预览不入库。MV3 SW 靠 performance + `collector.ts` 唤醒；补漏只有 loading 才清网络表，Shadow DOM 递归 ≤3 层。请求头透传用 `onSendHeaders` + 字面量 `"extraHeaders"`，只存 SW 内存 5 分钟。回包必须过 `isReply()`（监听器在但无人回复会 resolve(undefined)）；侧栏 6s 看门狗。解析结果累积历史（url 主键、上限12），当前页需显式按钮。验收用 `--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked`；`pnpm dev:ext` 也改写 dist，交付只跑 `pnpm build:ext`。
