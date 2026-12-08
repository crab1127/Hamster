# MediaForge 浏览器扩展

MV3 扩展，用 [CRXJS](https://crxjs.dev/vite-plugin) v3 + Vite 8 + React 19 开发。
当前进度：开发环境 + 端口发现 + **侧栏嗅探（DOM + 网络 + 持续采集三路合并）** + **卡片网格与多维度筛选** + **链接解析（服务端 yt-dlp）** + **一键入库（图片 import / 音视频采集 / 右键）**。
点工具栏图标**直接打开侧栏**（没有 popup 浮层，D-075）。
整体计划见 `docs/iterations/20-*.md`（嗅探与入库）与 `23-*.md`（链接解析与嗅探增强）；两者均已完成。

## 目录

```
manifest.config.ts      # 唯一的扩展清单，编译期注入，别手写 dist/manifest.json
vite.config.ts          # CRXJS + React Compiler + Tailwind v4
src/
  sidepanel/            # 侧栏（唯一 UI 入口）：嗅探 / 解析两个面板
  sidepanel/MediaCard.tsx    # 素材卡片：缩略图 + 角标 + 勾选 + 尺寸回填
  sidepanel/FilterBar.tsx    # 平铺筛选条：类型 / 分辨率 / 大小 / 格式 / 方向 / 排序
  sidepanel/ProbePanel.tsx   # 链接解析：粘贴 / 拖拽 / 解析本页 → 结果累积成历史 → 格式选择 → 下载
  sidepanel/useIngest.ts# 入库编排：图片队列 / 采集任务 / 2s 轮询
  background/index.ts   # service worker：消息分发 + 侧栏保活端口 + 「点图标开侧栏」
  background/api.ts     # 唯一的服务端 HTTP 客户端（import / collect / list / probe）
  background/context-menu.ts # 右键 4 项 + toolbar 徽标反馈
  background/recent.ts  # 「最近入库」storage（侧栏打开时消费并清角标）
  background/network.ts # webRequest 网络嗅探：按 tab 聚合、镜像到 storage.session
  content/index.ts      # 内容脚本（顶层）：应答 DOM 嗅探，不注入 UI
  content/collector.ts  # 内容脚本（全帧）：持续上报 performance 条目，顺带唤醒 worker
  content/sniff.ts      # DOM 嗅探 + performance 资源条目
  shared/config.ts      # 候选地址（3000–3010）+ 超时 + 入库路径
  shared/server.ts      # 端口探测与「上次连上的地址」记忆
  shared/client.ts      # 扩展页面 → 后台 / 内容脚本的消息封装
  shared/importer.ts    # 图片并发 3 队列 + 单条状态机（纯逻辑）
  shared/errors.ts      # 服务端错误码 → 中文文案
  shared/merge.ts       # 三路合并：DOM > 网络 > performance，按 URL 去重
  shared/keepalive.ts   # 侧栏打开期间保活 service worker
  shared/media.ts       # MediaItem 类型、三路共用的类型判定、筛选 / 排序与展示格式化
  shared/messages.ts    # 消息协议（mediaforge: 前缀）+ 入库 DTO
public/icons/           # 16/32/48/128 图标（由脚本生成，勿手改）
```

## 侧栏怎么用

1. `pnpm build:ext` 后加载 `dist`，**点工具栏图标即开侧栏**（`sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`，不需要先开 popup）。
2. 顶部两个入口：**嗅探**（这一页有什么）/ **解析**（我手上这个链接）。嗅探面板跟着面板所在窗口**当前激活标签页**走，切换标签页 / 导航 / 刷新会自动重扫。
3. 素材以**卡片网格**呈现（`repeat(auto-fill, minmax(140px, 1fr))`：320px 宽 2 列、480px 3 列），图上角标是格式 / 尺寸 / 体积 / 时长；尺寸未知的只显示已知项，不编 0。
4. 筛选条（平铺，不是抽屉）：
   - **类型**：全部 / 图片 / 视频 / 音频，带条数；
   - **分辨率**：≥720p / ≥1080p / ≥2K / ≥4K / 自定义短边阈值，**按短边判定**（竖屏 1080×1920 属于 1080p）；
   - **大小**：< 100 KB / 100 KB–1 MB / 1–10 MB / > 10 MB / 自定义下限；
   - **格式**：列表里实际出现过的扩展名；**方向**：横 / 竖 / 方（只对图片，且尺寸未知时不参与判断）；
   - **排序**：页面顺序（默认）/ 大小 / 尺寸 / 时长，未知值垫底。
   - **尺寸 / 大小未知的条目不会被筛掉**——宁可留一条角标是「—」的，也不让你以为扩展漏了。
5. 卡片左上角「网络」「性能」徽标表示这条**不是 DOM 里能直接看到的**：
   - **网络**：`webRequest` 观察到的响应（XHR 抓的图、CSS 背景、播放器加载的流清单），带 `content-length` 与真实 MIME；
   - **性能**：`performance` 条目补的（worker 启动窗口内的请求、Service Worker 缓存命中），只有 URL 与体积，类型按后缀 / `initiatorType` / 清单特征判断。
6. 底部的「已忽略 N 个内联流 / 不支持格式」是**知道但收不进来**的资源：`blob:` 流服务端取不到地址，svg/ico 没有素材价值；「已忽略 N 个流分片」是 HLS `.ts` / DASH `.m4s`（**只有本页出现过 m3u8 / mpd 清单时**才这么算，否则 `.ts` 按完整视频收）。
7. **AVIF / HEIC 会列出来但标「不可入库」**：服务端没有解码器，入库会被 422 拒。列出并禁用勾选，比静默吞掉诚实。
8. 图片的「入库地址」优先取**外层原图链接 > srcset 最大候选 > 懒加载 data-src > 当前显示那张**；后三种情况下尺寸可能显示为空或估算值（`naturalWidth` 在 srcset 下是按 `sizes` 折算的 CSS 像素，不是文件像素）。
9. 卡片渲染时会把真实尺寸回填（`<img onLoad>` 的 `naturalWidth`、无封面视频用 `<video preload="metadata">` 的 `videoWidth`），所以**滚动到之后分辨率筛选才认得它**——懒加载图在嗅探瞬间是拿不到尺寸的。
10. 列表每 2 秒拉一次后台快照（`updatedAt` 变了才重绘）：**播放之后才发出的 m3u8 / 分片会自动出现**，不用点「刷新」。

## 链接解析怎么用

「解析」面板处理的是**你手上那个地址**（别的标签页看到的、聊天窗口里复制的），跟当前页无关：

1. 把链接**拖进侧栏**、粘贴进输入框回车，或点「从剪贴板」。
2. **「解析本页」** 拿当前标签页地址解析——当前页是拖不进来的（拖拽只能拖页面里的元素，拖不进页面自身），所以这一项必须点按钮。读不到标签页地址时按钮是灰的。
3. **解析结果会累积，不会互相清空**：连着解析三个链接，三条都在列表里，最新的排最前，每条自己记着选中的画质；同一地址再解析只刷新那一条（不堆重复项），最多留 12 条，顶部「清空」一次性收拾。切到「嗅探」再切回来，记录还在。
4. 扩展只把地址递给服务端 `POST /api/collect/probe`（`yt-dlp -J --no-playlist --skip-download`，30s 上限、结果缓存 5 分钟），由服务端判定 `route`：
   - `route=collect`（视频 / 音频）→ 列出**可选格式**（按高度降序，纯音频沉底），挑一个后带 `format_id` 建采集任务；
   - `route=import`（图片直链）→ 直接走同步 import 入库，不建 yt-dlp 任务。
5. 判型只在服务端做一份，前端不重复实现——否则「解析看到 4K、下载却只给 720p」这类漂移迟早出现。
6. 拖拽时 `dragover` 必须无条件 `preventDefault`：否则浏览器会把整个侧栏导航到那个 URL，面板直接废掉，只能关掉重开。
7. 解析请求会带上原站请求头（Referer / Cookie / UA，只存 service worker 内存、5 分钟过期），B 站这类站点不带 Referer 直接 403。
8. 失败的条目也留着（带服务端原因和「重试」）：`INVALID_URL` 说明地址被 SSRF 规则挡了，`OFFLINE` 说明服务端没起——这两种错法完全不同，静默消失只会让人重复踩。

## 网络嗅探：三路怎么分工

MV3 的 service worker 空闲约 30 秒就被回收。Chrome 158 实测 `webRequest` 事件**能**唤醒已终止的 worker，丢的只是 worker 启动那一小段；但用户往往「打开页面 → 才开侧栏」，这段时间根本没有监听者。所以三条通道各管一段：

| 通道 | 何时生效 | 提供什么 |
|---|---|---|
| DOM 嗅探（顶层内容脚本，`document_idle`） | 侧栏请求时 | 页面里真实渲染的 `img` / `video` / 外层原图链接，按文档顺序 |
| `webRequest`（service worker） | worker 醒着时的所有请求 | `content-type` / `content-length` / `content-range`；iframe 播放器、XHR 拉的清单都算 |
| `collector`（全帧内容脚本，`document_start` 起每 700ms 增量上报） | 页面从载入到关闭 | `performance` 资源条目；上报消息本身会唤醒 worker，覆盖启动窗口与缓存命中 |

侧栏挂载时会 `chrome.runtime.connect` 建一条长连接并每 20 秒 ping 一次（`shared/keepalive.ts`），把 worker 拴住；关闭侧栏即断开，不做常驻。没有这条连接，用户滚动画廊触发的懒加载、播放器新分片就都收不到。

侧栏同时每 2 秒拉一次后台快照（`updatedAt` 变了才重绘），所以**打开侧栏之后新出现的 m3u8 / mp4 / 懒加载图会自动进列表**，不需要手动刷新；同址刷新（F5）仍由 `tabs.onUpdated` 的 `complete` 触发一次重扫。

## 怎么把素材收进库

点卡片即勾选（不可入库的卡片是 `disabled` 的），操作条上有「全选」（只作用于当前筛选结果）、「入库选中 (N)」「采集本页」。

| 类型 | 走哪条路 | 说明 |
|---|---|---|
| 图片 | `POST /api/import/url` | 并发 3 队列，逐条显示「排队中 / 导入中 / 已入库 / 已存在 / 失败」。`referer` 自动带页面地址（绕防盗链），`file_name` 取 URL 末段 |
| 视频 / 音频 | `POST /api/collect/tasks` | yt-dlp 下载，2s 轮询显示进度；直链可采。已完成的条目不重发，失败项可重新勾选重试 |
| 整页 | 「采集本页」按钮 | 用**页面地址**建一个采集任务。B 站 / YouTube 的 `<video src>` 往往是 `blob:`，取不到地址，只能整页交给 yt-dlp 解析 |
| 解析面板选中的格式 | `POST /api/collect/tasks` + `format_id` | `format_id` 是 probe 给的 `selector`（可能形如 `137+ba`），服务端用白名单洗过才拼进 `yt-dlp -f`；纯视频轨会自动补音轨 |

- **`deduped`（「已存在」）不是失败**：库里已有同一张图时服务端返回已有素材 id，扩展不报错，只是不新增。重复收藏同一批是常态。
- **失败原因按错误码翻译成中文**（`shared/errors.ts`），例如 `INVALID_URL` → 「地址不合法：只允许公网 http(s)，内网 / 回环地址会被拒绝」；`TOOL_NOT_READY` → 「yt-dlp 还没安装」。
- 所有入库 HTTP 都在 **service worker** 里发（`background/api.ts`）：侧栏没有本机端口的 host 权限，直连会被 CORS 挡；sw 还复用 `connectServer()` 探出的实际地址，端口漂移可自愈。
- **右键菜单**：图片上右键 → 直接单张收藏；链接 / 音视频 / 页面右键 → 收藏或整页采集。结果用工具栏图标上的**徽标计数**提示，记录写进 `chrome.storage.local`；打开侧栏即清角标（不申请系统通知权限）。
- 勾选与状态按「标签页 + URL + 刷新序号」隔离：换页 / 刷新后归零，不会把上一页的「已入库」贴到新页面。

## 怎么找到服务端

桌面版从 **3000** 起 bind，被占用就 +1，最多到 **3010**（服务端 `EMBEDDED_PORT_ATTEMPTS`）。
扩展不知道这次用的是哪个端口，于是：

1. 先单请求试 `chrome.storage.local` 里记着的上一个地址（`mediaforge.serverBaseUrl`）；
2. 不行就把 3000–3010 **并行**扫一遍（每个 1.5s 超时），第一个返回带 `version` 的 `/api/health` 胜出；
3. 连上后记住该地址；侧栏的「重新检测」会跳过缓存重扫（服务端换端口后用它）。

所以服务端重启换了端口，扩展自己会跟上；3000–3010 全被占才会显示「未连接」。
`manifest` 的 `host_permissions` 必须覆盖整段 11 个端口——少一个，那个端口上的服务端就会被 CORS 拦成「未启动」。

## 开发

```bash
pnpm install
pnpm dev:ext                 # 等价于 pnpm --filter browser-extension dev
```

1. dev server 起在 `http://127.0.0.1:5174`（**不是** 5173，5173 留给 `apps/web`）。
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`），开启「开发者模式」→「加载已解压的扩展程序」→ 选 `apps/browser-extension/dist`。
3. 改侧栏代码是 HMR，不用重载；改 `background` / `content` / `manifest.config.ts` 时 CRXJS 会重载扩展——**内容脚本清单变了要手动点一次扩展的刷新**。
4. `dist` 里的侧栏页面只是一个加载页，真正的页面从 dev server 拿——**dev 期间别关 dev server**，否则侧栏一直停在「CRXJS DEV MODE / Connecting to the Vite dev server…」。想脱离 dev server 验证，就先 `pnpm build:ext` 覆盖成生产产物再 reload 扩展（面板与内容脚本都在本地）。
5. **验收一律用生产构建**：`pnpm dev:ext` 会把 `dist` 改写成 dev 版清单（`side_panel` 指向那个加载页，内容脚本是去 5174 取模块的 loader）。留着 dev 产物排查侧栏问题，会引入一个「必须有 5174」的隐式依赖。

联调本地服务：

```bash
pnpm dev:server              # Rust 服务端，127.0.0.1:3000
pnpm build:ext               # 生产包，产物同样在 dist/
```

`pnpm build:ext` 之后 `dist` 是完整可分发目录（含 manifest、图标、侧栏静态页），可以直接「加载已解压」或压成 zip 上传商店。

## 环境变量

| 变量 | 默认值 | 作用 |
|---|---|---|
| `VITE_API_BASE_URL` | 无（按 3000–3010 探测） | 本机地址 → 排第一、后面接区间；远程地址 → 只认它 |
| `VITE_API_PORT_START` | `3000` | 探测区间起点（服务端不在默认区间时改这个） |
| `VITE_API_PORT_ATTEMPTS` | `11` | 区间长度，需与服务端 `EMBEDDED_PORT_ATTEMPTS` 一致 |
| `VITE_WEB_BASE_URL` | `http://127.0.0.1:5173` | 「打开素材库」跳转的前端地址 |

改区间要重新 build（`host_permissions` 是编译期产物）。
`apps/browser-extension/src/shared/config.ts` 与 `manifest.config.ts` 读的是同一批环境变量，两边必须一起改。

## 约定

- **一切跨端消息走 `src/shared/messages.ts`**，消息体带 `mediaforge:` 前缀。新增能力先加常量与类型，再写两端的 listener。
- **`sendMessage` 的回包必须校验**（`shared/client.ts` 的 `isReply()`）：找不到接收方会 reject，但「监听器还在、没人 `sendResponse`」时 Chrome 是 `resolve(undefined)`。直接当 DTO 用会在 `.then` 里抛 `TypeError`，状态机停摆——侧栏永久骨架屏就是这么来的（D-076）。配合 2.5s 超时与错误态的「刷新页面」按钮。
- **骨架屏不许无限**（D-077）：`resolveTargetTab()` 有 1.5s 截止，App 另有 6s 看门狗。扩展重载后没关掉的旧面板会变成孤儿上下文（`chrome.tabs.query` 的 Promise 不回包也不报错），这时 UI 必须说「读不到当前标签页」并给「重新载入侧栏」——孤儿上下文只能整页重载，刷新网页没有任何用。
- **网络请求只在 background 发**：侧栏与内容脚本都不直接 fetch 服务端，换鉴权/加重试只改一处。
- 内容脚本**不注入 UI、不改页面 DOM**；只在 `chrome.runtime.onMessage` 里应答。
- service worker 没有 DOM，也不保证常驻（会被回收）；状态用 `chrome.storage`，别放模块变量。
- `manifest.config.ts` 里 `permissions` 只加真的要用的：目前是 `storage` / `activeTab` / `tabs` / `scripting` / `sidePanel` / `webRequest` / `contextMenus`，`host_permissions` 是本机 3000–3010 + 前端 origin + `http(s)://*/*`（网络嗅探只能观察 match 到的站点）。
- **入库状态按 `scopeKey` 隔离、不做跨页持久化**：换页后重新嗅探、状态归零是预期行为；服务端 `deduped` 已经保证重复收藏零副作用。
- 右键菜单在 `chrome.runtime.onInstalled` 注册（先 `removeAll` 保证更新不残留）；MV3 没有「列出菜单」的 API，菜单清单额外写进 `chrome.storage.local` 的 `mediaforge.contextMenus` 供诊断。
- 侧栏拿「当前页」的方式：`chrome.windows.getCurrent()` → `chrome.tabs.query({ active, windowId })`，拿不到才退回 `lastFocusedWindow`。别改成 `currentWindow: true` 硬猜（面板不是标签页）。
- 嗅探结果是**快照**，DOM 那部分不发请求；换了标签页由 `tabs.onActivated` / `onUpdated` 触发重扫，同址刷新（F5）靠 `nonce`。
- 网络记录按 `tabId` 存，导航（`loading` / url 变化）与关标签页就清空——不清会把上一页的素材串进新页面。
- 合并键是 `kind|规范化 URL`（去 fragment 保 query），**别按文件名模糊匹配**：同名的不同文件会被误合并。体积只沿用高优先级来源，`performance.transferSize` 对 Range 请求只是片段大小。
- service worker 会被回收，`shared/server.ts` 里的地址缓存是「快路径」，真相在 `chrome.storage.local`；不要把端口逻辑改成只依赖模块变量。网络记录同理，真相在 `chrome.storage.session`。

## 已知限制

- 只适配 Chromium（Edge/Chrome 116+）。Firefox 需要在 `crx({ manifest, browser: "firefox" })` 下另生成一份，尚未做。
- **首屏的网络请求可能只有 `performance` 兜底**（worker 当时已死），带 MIME、无扩展名的 CDN 图会等到侧栏打开后才出现；这是 MV3 生命周期限制，不是嗅探漏了。
- 侧栏自己的缩略图请求会被记到面板那个 tab 上（按 tabId 取用不会串页，只是多占几条 session 存储），单 tab 上限 600 条。
- **无后缀 + 只能靠响应头证明是媒体 + 又正好落在 worker 启动窗口内的 XHR** 仍可能漏（例如 `videoplayback?mime=video%2Fmp4`）：`collector` 从 `performance` 只拿得到名字。要吃掉这类只能上 `chrome.debugger`（顶部常驻调试横幅），默认不启用。
- 图标是脚本画的占位图（黑底播放三角），设计稿到位后替换 `public/icons/*.png` 即可，manifest 不用改。
