# MediaForge 浏览器扩展

MV3 扩展，用 [CRXJS](https://crxjs.dev/vite-plugin) v3 + Vite 8 + React 19 开发。
当前进度：开发环境 + 端口发现 + **侧栏嗅探（DOM + 网络 + performance 三路合并）** + **一键入库（图片 import / 音视频采集 / 右键 / popup）**。
整体计划见 `docs/iterations/20-*.md`；迭代 20 已完成，验收 8 项全覆盖（真实服务端导入、B 站整页采集、250 图压测）。

## 目录

```
manifest.config.ts      # 唯一的扩展清单，编译期注入，别手写 dist/manifest.json
vite.config.ts          # CRXJS + React Compiler + Tailwind v4
src/
  sidepanel/            # 侧栏（主入口）：嗅探列表、筛选、排序、勾选、批量入库、采集进度
  sidepanel/useIngest.ts# 入库编排：图片队列 / 采集任务 / 2s 轮询
  popup/                # 工具栏弹窗：状态 + 最近入库 + 「打开侧栏」「素材库」入口
  background/index.ts   # service worker：消息分发 + 侧栏保活端口
  background/api.ts     # 唯一的服务端 HTTP 客户端（import / collect / list）
  background/context-menu.ts # 右键 4 项 + toolbar 徽标反馈
  background/recent.ts  # 「最近入库」storage（popup 与侧栏共用）
  background/network.ts # webRequest 网络嗅探：按 tab 聚合、镜像到 storage.session
  content/index.ts      # 内容脚本：应答说明（page-media / sniff），不注入 UI
  content/sniff.ts      # DOM 嗅探 + performance 资源条目
  shared/config.ts      # 候选地址（3000–3010）+ 超时 + 入库路径
  shared/server.ts      # 端口探测与「上次连上的地址」记忆
  shared/client.ts      # 扩展页面 → 后台 / 内容脚本的消息封装
  shared/importer.ts    # 图片并发 3 队列 + 单条状态机（纯逻辑）
  shared/errors.ts      # 服务端错误码 → 中文文案
  shared/merge.ts       # 三路合并：DOM > 网络 > performance，按 URL 去重
  shared/keepalive.ts   # 侧栏打开期间保活 service worker
  shared/media.ts       # MediaItem 类型、来源推断、排序与展示格式化
  shared/messages.ts    # 消息协议（mediaforge: 前缀）+ 入库 DTO
public/icons/           # 16/32/48/128 图标（由脚本生成，勿手改）
```

## 侧栏怎么用

1. `pnpm dev:ext` 后加载 `dist`，点工具栏图标 → **打开侧栏**（`chrome.sidePanel.open` 只在用户手势里能调）。
2. 侧栏列出面板所在窗口**当前激活标签页**的素材，切换标签页 / 导航 / 刷新会自动重扫。
3. 筛选：按图片 / 视频 / 音频；「隐藏小图」把短边 < 64px 的图标、追踪像素过滤掉。
4. 排序：**页面顺序**（默认，DOM 文档顺序在前、补出来的条目追加在后）/ **按大小** / **按尺寸**，未知值垫底。
5. 行尾的「网络」「性能」徽标表示这条**不是 DOM 里能直接看到的**：
   - **网络**：`webRequest` 观察到的响应（XHR 抓的图、CSS 背景、播放器加载的流清单），带 `content-length` 与真实 MIME；
   - **性能**：页面 `performance` 条目补的（worker 醒着之前就发生的请求、Service Worker 缓存命中），只有 URL 与体积，类型靠后缀猜。
6. 列表底部的「已忽略 N 个内联流 / 不支持格式」是**知道但收不进来**的资源：`blob:` 流服务端取不到地址，svg/avif/ico 没有解码器；「已忽略 N 个流分片」是 HLS `.ts` / DASH `.m4s`，一个视频几百个，只计数。
7. 图片的「入库地址」优先取**外层原图链接 > srcset 最大候选 > 懒加载 data-src > 当前显示那张**；后三种情况下尺寸可能显示为空或估算值（`naturalWidth` 在 srcset 下是按 `sizes` 折算的 CSS 像素，不是文件像素）。

## 网络嗅探为什么「要打开侧栏才灵」

MV3 的 service worker 空闲约 30 秒就被回收，而 **`webRequest` 事件不能唤醒已终止的 worker**。实测：扩展刚装好、页面加载时 worker 已经死掉 → 首屏请求一条都记录不到；被任何消息唤醒之后的新请求才进得来。

所以三路分工是：

| 时机 | 覆盖 |
|---|---|
| 页面首屏（worker 死着） | DOM 嗅探 + `performance` 条目（无 MIME，无扩展名的 CDN 图会漏） |
| 侧栏打开之后 | `webRequest` 全量（带 `content-length` 与 MIME，HLS 分片只计数） |

侧栏挂载时会 `chrome.runtime.connect` 建一条长连接并每 20 秒 ping 一次（`shared/keepalive.ts`），把 worker 拴住；关闭侧栏即断开，不做常驻。没有这条连接，用户滚动画廊触发的懒加载、播放器新分片就都收不到。

工作流是：打开侧栏 → 上下滚一滚 / 让它加载 → 点「刷新」补齐。首屏那批由「性能」徽标的条目兜住，不会丢。

## 怎么把素材收进库

侧栏列表每行有勾选框，操作条上有「全选」（只作用于当前筛选结果）、「入库选中 (N)」「采集本页」。

| 类型 | 走哪条路 | 说明 |
|---|---|---|
| 图片 | `POST /api/import/url` | 并发 3 队列，逐条显示「排队中 / 导入中 / 已入库 / 已存在 / 失败」。`referer` 自动带页面地址（绕防盗链），`file_name` 取 URL 末段 |
| 视频 / 音频 | `POST /api/collect/tasks` | yt-dlp 下载，2s 轮询显示进度；直链可采。已完成的条目不重发，失败项可重新勾选重试 |
| 整页 | 「采集本页」按钮 | 用**页面地址**建一个采集任务。B 站 / YouTube 的 `<video src>` 往往是 `blob:`，取不到地址，只能整页交给 yt-dlp 解析 |

- **`deduped`（「已存在」）不是失败**：库里已有同一张图时服务端返回已有素材 id，扩展不报错，只是不新增。重复收藏同一批是常态。
- **失败原因按错误码翻译成中文**（`shared/errors.ts`），例如 `INVALID_URL` → 「地址不合法：只允许公网 http(s)，内网 / 回环地址会被拒绝」；`TOOL_NOT_READY` → 「yt-dlp 还没安装」。
- 所有入库 HTTP 都在 **service worker** 里发（`background/api.ts`）：popup / 侧栏没有本机端口的 host 权限，直连会被 CORS 挡；sw 还复用 `connectServer()` 探出的实际地址，端口漂移可自愈。
- **右键菜单**：图片上右键 → 直接单张收藏；链接 / 音视频 / 页面右键 → 收藏或整页采集。结果用工具栏图标上的**徽标计数**提示，并在 popup 的「最近入库」里列出（不申请系统通知权限）。
- 勾选与状态按「标签页 + URL + 刷新序号」隔离：换页 / 刷新后归零，不会把上一页的「已入库」贴到新页面。

## 怎么找到服务端

桌面版从 **3000** 起 bind，被占用就 +1，最多到 **3010**（服务端 `EMBEDDED_PORT_ATTEMPTS`）。
扩展不知道这次用的是哪个端口，于是：

1. 先单请求试 `chrome.storage.local` 里记着的上一个地址（`mediaforge.serverBaseUrl`）；
2. 不行就把 3000–3010 **并行**扫一遍（每个 1.5s 超时），第一个返回带 `version` 的 `/api/health` 胜出；
3. 连上后记住该地址；popup 的「重新检测」会跳过缓存重扫（服务端换端口后用它）。

所以服务端重启换了端口，扩展自己会跟上；3000–3010 全被占才会显示「未连接」。
`manifest` 的 `host_permissions` 必须覆盖整段 11 个端口——少一个，那个端口上的服务端就会被 CORS 拦成「未启动」。

## 开发

```bash
pnpm install
pnpm dev:ext                 # 等价于 pnpm --filter browser-extension dev
```

1. dev server 起在 `http://127.0.0.1:5174`（**不是** 5173，5173 留给 `apps/web`）。
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`），开启「开发者模式」→「加载已解压的扩展程序」→ 选 `apps/browser-extension/dist`。
3. 改 popup 代码是 HMR，不用重载；改 `background` / `content` 时 CRXJS 会自动重载扩展。
4. `dist` 里的 popup 页面只是一个加载页，真正的页面从 dev server 拿——**dev 期间别关 dev server**，否则弹窗显示 "An unknown error occurred"。

联调本地服务：

```bash
pnpm dev:server              # Rust 服务端，127.0.0.1:3000
pnpm build:ext               # 生产包，产物同样在 dist/
```

`pnpm build:ext` 之后 `dist` 是完整可分发目录（含 manifest、图标、popup 静态页），可以直接「加载已解压」或压成 zip 上传商店。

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
- **网络请求只在 background 发**：popup 与内容脚本都不直接 fetch 服务端，换鉴权/加重试只改一处。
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
- 侧栏自己的缩略图请求会被记到面板那个 tab 上（按 tabId 取用不会串页，只是多占几条 session 存储），单 tab 上限 400 条。
- 把 popup 页面当普通标签页打开时，「当前页面」会显示“当前页面不允许注入脚本”——这是对的，它统计的就是它自己（扩展页没有内容脚本）。
- 图标是脚本画的占位图（黑底播放三角），设计稿到位后替换 `public/icons/*.png` 即可，manifest 不用改。
