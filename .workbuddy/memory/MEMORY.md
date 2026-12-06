# 项目记忆（hdm-assets / MediaForge）

## 流程与结构
- 任务书 `docs/iterations/`（00 基线 + 01~22）；开工读基线 + 当前迭代；进度 `PROGRESS.md`，取舍 `DECISIONS.md`（ADR 递增不翻案）；实现与文档冲突先改文档。契约唯一源 `crates/api-contract/src/`（路径 `paths.rs`），web 手写 snake_case 镜像；表只加 `000N_*.sql`。
- 现状：01–22 全部完成；迭代 20 验收 8 项全覆盖（#2 真 web 5 条、#4 B 站真视频、#8 250 图压测）。

## 服务端硬约束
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
- 入库只在 service worker 发：图片 `POST /api/import/url` 并发 3 + 状态机（deduped 正常），音视频/整页 `POST /api/collect/tasks` + 2s 轮询；右键 4 项在 onInstalled 注册、清单写 storage.local。import 超时 45s / collect 10s。
- 请求头透传（D-073）：`onSendHeaders` + 字面量 `"extraHeaders"`（不能用 enum 对象）抓 cookie/referer/UA，**只存 SW 内存**、5 分钟 TTL；查头要用 `thumbnailUrl ?? url`（浏览器实际加载的 AVIF，不是入库的 WebP）。服务端校验 CR/LF 与长度，Cookie/Referer 只在首 host 用、跨站重定向卸掉；只覆盖图片 import。
- 隔离验收：3065 + 独立 data_dir + 扩展 3060 区间 + web 指向 3065，每次换空目录，之后恢复两个生产 dist。`has_thumbnail`/`color_dominant` 异步结算，断言前轮询两者；缩略图 URL `/api/assets/{id}/thumbnail?size=medium`；picsum 302 后原址与 CDN 直链按内容哈希判重。
