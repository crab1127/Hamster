# 迭代 30 — 通用直链下载（aria2-next CLI）

> 用户需求链路：**「采集支持输入 http 直链下载，下载功能打算怎么实现」→「不想自己写，用 aria2-next」→「参考 rayburst 项目」→「能直接命令行调用吗」→「大量下载有性能问题吗」→「CLI 支持种子和磁力吗」**
>
> 结论先说：新建一条**独立于 yt-dlp 采集**的通用下载链路，引擎用 **aria2-next 的 CLI 模式**（每任务一进程，不开 RPC daemon）；复用 `download_tasks` 状态机与现有进程管理；**不自写 HTTP runner、不新建任务表、不常驻服务**。BT/磁力链接放迭代 31。

---

## 1. 需求

1. 粘贴一条或多条 http(s) 直链，下载**任意文件类型**（视频 / 图片 / PDF / zip / 音频 / 其他二进制），完成后自动入库；
2. 带任务状态（排队 / 下载中 / 失败）、暂停 / 继续 / 取消、断点续传；
3. 批量下载时不能把机器或目标站点打爆——要有并发闸门；
4. 与现有「采集页 yt-dlp 下载」「图片 URL 导入」语义一致，不引入第三套入库逻辑。

---

## 2. 现状：已有两条下载链路，缺的是「任意直链」

| 链路 | 入口 | 引擎 | 范围 | 状态 |
|---|---|---|---|---|
| 采集直链 | `/collect` 粘贴视频/音频 URL | yt-dlp（工具托管） | 视频站点 + 视频直链 | 有任务状态机、暂停/续传、`.part` |
| 图片直链 | `POST /api/import/url` | reqwest 一次性拉取 | 图片，≤100MB，同步入库 | 无任务、无进度 |
| 本地文件 | `POST /api/assets/scan` + 拖拽 | 无（原地索引） | 本地文件/文件夹 | 有扫描进度 |

`probe` 当前按内容把请求分流到前两条。**没有「贴任意直链 → 下载成文件 → 入库」这一条**，PDF/zip 这类文件既走不了 yt-dlp（不认），也走不了 import（限图片 + 100MB）。

已确认 `scanner::process_file` **对任何扩展名都会入库**，只是非媒体文件不排缩略图/向量任务——所以「任意文件类型」这个承诺在入库侧能兑现，缺的只是下载侧。

---

## 3. 方案选型（三次收敛）

### 3.1 不用 yt-dlp 的 generic extractor

它虽然能下普通直链，但进度、暂停、文件类型判断全是视频语义，PDF/zip 不认，且要先装工具。**通用下载器不该绑在 yt-dlp 上**。

### 3.2 不自写 reqwest 流式 runner

上一版方案是写 `collect/http_runner.rs`：流式落盘、Range 续传、超时重试、SSRF 校验，约 600 行核心代码。用户明确「不想自己写」，改用成熟引擎。

### 3.3 CLI 模式，不开 RPC daemon

rayburst 是 daemon + JSON-RPC 的先例，但我们选 **CLI 每任务一进程**：

| 能力 | daemon + RPC | CLI 每次调用 |
|---|---|---|
| 多连接分段 | ✅ | ✅ **完全一样**（`-x` + `-s`） |
| 断点续传 | SQLite session | `.aria2` 控制文件 + `-c` |
| 暂停/恢复 | `aria2.pause` / `unpause` | 杀进程 + 重跑同一条命令 |
| 完成判断 | WebSocket 事件 + 断线对账 | 进程退出码（更简单） |
| 进度 | JSON `tellStatus`，干净 | 需解析控制台行或轮询文件 |
| 生命周期 | 随机端口 / secret / 崩溃重启 | 无 |

**关键事实**：rayburst 用的 `aria2-next.exe` 就是 aria2c 的改名版——它启动 daemon 时才传 `--enable-rpc=true`（`engine/config.rs:216`），不传就是标准命令行下载器。CLI 模式不需要端口、secret、gid 映射、WebSocket 对账、RPC 契约探测，且**跟我们现有 yt-dlp runner 的进程模型完全同构**（`TaskControl` 杀进程树、任务状态机直接复用）。

daemon 唯一真正占优的场景是几百并发（单进程共享连接池与 cache），但那个量级目标站早封 IP 了，不是素材库会遇到的规模。

### 3.4 GPL-2.0 合规

aria2-next 是 **GPL-2.0**。作为**独立外部进程**调用、不做静态链接，按通常理解不传染主程序；项目里 FFmpeg（LGPL/GPL）已是同样先例。做法照抄工具托管模式：

- 托管在 `{data_dir}/tools/aria2-next/<version>/` + `current`，走现有加速前缀/镜像机制；
- 设置页工具卡片标注 GPL-2.0 + 提供源码链接；
- 我们是**运行时按需下载托管**，不是打包分发，合规压力比 rayburst（sidecar 随包分发）更小。

---

## 4. 参考 rayburst：抄什么、不抄什么

`D:\tmp\rayburst-main`（Tauri + Rust + Vue + aria2-next）是完整先例，但只在以下机制上参考：

**抄：**
- **文件名所有权归引擎**——优先级 `out` > 持久化路径 > filename-hint > Content-Disposition > URL basename，我们只指定下载目录和 task 文件名，不猜扩展名；
- `--bt-save-metadata` 一类的续传友好参数思路（HTTP 侧对应 `.aria2` + `-c`）；
- **路径前缀坑**（见 5.9）。

**不抄：**
- daemon 生命周期 / supervisor 8 状态 + 崩溃预算 + 指数退避（server 本身常驻，简化成启动即拉起、崩溃有限次重启）；
- WebSocket 完成事件 + `reconcile_stopped_tasks()` 对账（CLI 靠退出码，不需要对账）；
- Tauri sidecar 分发（我们用 `ToolManager` 托管）；
- `post_download` 外部程序后置处理（换成 `process_file` 入库）。

---

## 5. 设计

### 5.1 执行链路

```
用户粘贴多条 URL
   ↓ POST /api/downloads（批量建任务）
逐条：复用 import.rs 校验 URL/私网拒绝/header 清洗 → 判重（source_url）
   ↓ 插入 download_tasks（engine=aria2, state=waiting）
并发闸门（最多 8 个 running）
   ↓ 每个任务起一个 aria2-next.exe 进程
aria2 分段下载 → .aria2 控制文件 + 目标文件（落 downloads/{task_id}/）
   ↓ 进程退出
退出码 0 → process_file 入库 + backfill_source
退出码非 0 → 失败态，可重试
```

### 5.2 任务模型：复用 `download_tasks`，只加一列

迁移 `0015_download_engine.sql`：

```sql
ALTER TABLE download_tasks ADD COLUMN engine TEXT NOT NULL DEFAULT 'ytdlp';
```

- `ytdlp` = 现有采集任务（行为不变）
- `aria2` = 本次新增的通用下载任务

**不需要 `remote_gid` 列**：CLI 模式下没有 aria2 的 gid 概念，任务 id 就是我们的进程/文件标识。任务中心（迭代 28）已聚合 `download_tasks`，加一个 engine 字段即可，前端任务列表与角标不用改。

### 5.3 CLI runner（新建 `collect/aria2_runner.rs`）

核心是拼参数 + 管进程，约 50 行：

```bash
aria2-next.exe \
  --dir="D:\data\downloads\{task_id}" \
  --out="{safe_filename}" \
  --continue=true \
  --max-connection-per-server=8 \
  --split=8 \
  --min-split-size=1M \
  --file-allocation=none \
  --header="Referer: ..." \
  --header="Cookie: ..." \
  --user-agent="..." \
  --retry-wait=2 \
  --max-tries=5 \
  "https://example.com/file.mp4"
```

- `-c/--continue`：断点续传靠 `.aria2` 控制文件，**暂停 = 杀进程，恢复 = 重跑同一条命令**（复用 `TaskControl` 现有逻辑）；
- `-x 8` + `-s 8`：分段下载，不用 16——并发多任务时 128 连接容易触发目标站封 IP；
- `--file-allocation=none`：禁用预分配，避免大文件预分配造成的磁盘碎片；也便于将来用轮询文件大小拿进度（分段并行会高估，但最终准确）。

### 5.4 完成判断与进度

- **完成/失败靠进程退出码**（`--seed-time=0` 只对 BT 有意义，HTTP 直链下载完自然退出）；
- **进度采用方案 A：不解析控制台，只显示「下载中」**。理由：CLI 解析 `--summary-interval=1` 的 `\r` 刷新行要写脆弱正则，aria2 升级可能漂移；任务中心已有三态（waiting/running/failed），indeterminate 进度条够用。将来需要精确百分比再加 B（解析控制台）或 C（轮询文件大小）。

> **实现硬约束**：如果用 `Command` capture stdout 却不消费，pipe buffer 填满后 aria2c 会**卡死**。选方案 A 就直接 `Stdio::null()`，没 pipe 就没这个问题。

### 5.5 并发闸门

在现有 `download_tasks` 的 waiting/running 状态上加 worker pool：

- 最多 **8 个 running**，批量 20 个链接进来 → 8 个开跑、12 个 waiting，完成一个补一个；
- 与 yt-dlp runner 已有的"每任务一进程"模型一致，`TaskControl` 与状态机直接复用；
- 并发数做成设置项（默认 8），单任务分段固定 8。

量化对照：

| 并发数 | 进程内存 | TCP 连接（8 分段） | 判断 |
|---|---|---|---|
| 4–8 | ~150–400MB | 32–64 | 完全轻松 |
| 20 | ~600MB | 160 | 磁盘/带宽先撑不住 |
| 100 | ~3GB | 800 | 会出问题，但 daemon 也一样 |

瓶颈排序：目标站限流 > 磁盘 IO > 本机带宽 > 进程内存。

### 5.6 安全：复用 `import.rs`，不抄第二遍

`import.rs` 已有 URL 校验、私网拒绝、逐跳重定向校验、header 清洗（D-073）。http runner 直接调用抽出的 `ensure_public_url` + `safe_header`，不能漏 SSRF：

- Cookie/Referer 只内存用一次、不落库、跨站重定向卸掉；
- 服务端校验 CR/LF 与 header 长度（防止把 `--header` 参数注入成 aria2 选项）；
- 所有 aria2 参数**逐项作为独立 argv 传递**，不拼 shell 字符串。

### 5.7 判重与类型

- **判重**：下载前按 `source_url` 查（复用 `find_by_source_url`），命中直接跳过不发请求；下载后 `process_file` 按 content hash 兜底；
- **类型**：不做魔数白名单（否则「任意文件」兑现不了），但可从前 512 字节挡 HTML 错误页伪装成 `.mp4`（同 import 的思路）；
- **非媒体文件**（PDF/zip）入库成 file 素材但无缩略图/向量——`process_file` 现状如此，不用改。

### 5.8 入库

复用 `CollectService::ingest` + `backfill_source`。下载目录 `{data_dir}/downloads/{task_id}/` 里的文件交给 `process_file`，完成后清任务（或标 completed，与现有采集任务行为一致）。

### 5.9 Windows 路径坑（必须处理）

rayburst 在 `engine/state.rs:11` 专门注释：**MinGW 编译的 aria2c 解析不了 `\\?\` 前缀**。aria2-next 的 exe 同源，传 `--dir` / `--out` 时必须把 `\\?\D:\...` strip 成 `D:\...`，否则下载静默失败。

---

## 6. 契约与前端

**API：**

- `POST /api/downloads`：批量贴 URL（上限 20），一次建多个任务；
- `GET /api/collect/tasks` 复用列表，DTO 加 `engine`；
- 暂停 / 继续 / 取消 / 删除复用现有接口，按 `engine` 分流进程控制。

**前端：**

- 入口放在现有 `/collect` 页（任务列表与组件共用），加一个「批量直链下载」输入框；不新建 `/downloads` 页；
- 任务列表复用采集页组件，aria2 任务显示「下载中」无百分比；
- 任务中心角标与列表自动包含新任务（服务端已聚合 `download_tasks`）。

---

## 7. 明确未做（BT / 磁力放迭代 31）

CLI **原生支持**种子和磁力：

```bash
aria2-next.exe --seed-time=0 --dir="..." "D:\path\file.torrent"
aria2-next.exe --seed-time=0 --dir="..." --enable-dht=true \
  --bt-save-metadata=true "magnet:?xt=urn:btih:..."
```

但接入我们有 4 个额外坑，不适合塞进迭代 30：

1. **`--seed-time=0` 强制**：BT 默认做种到分享率 1.0，进程不退出，靠退出码判断完成会永远卡住；
2. **一个种子 = N 个文件**：`process_file` 是单文件语义，要么扫目录批量入库，要么 `--show-files` + `--select-file=1,3-5` 挑媒体文件——改动面落在素材数据模型，比下载器本身大；
3. **磁力续传要先拿 metadata**：`--bt-save-metadata=true` 存 `.torrent` 供下次续传；判重键从 `source_url` 换成 `btih`（infohash）；
4. **入站端口与 DHT**：需 `--listen-port=6881-6883` 接 peer，DHT 要 UDP 可达，NAT 后面速度打折。

迭代 30 的 HTTP 直链已经覆盖「各种类型」（视频/图片/PDF/zip 同一条路），BT 单列迭代 31。

---

## 8. 改动文件

- **新增**：`apps/server/migrations/0015_download_engine.sql`、`apps/server/src/assets/collect/aria2_runner.rs`、`docs/iterations/30-通用直链下载（aria2-next CLI）.md`
- **修改**：
  - `crates/api-contract/src/collect.rs`（DTO 加 `engine`、新增 `POST /api/downloads`）
  - `apps/server/src/assets/collect/task.rs`（engine 分流、并发闸门）
  - `apps/server/src/assets/import.rs`（抽出 `ensure_public_url` / `safe_header` 给 runner 复用）
  - `crates/model-runtime/src/tool.rs`（加 `ToolId::Aria2`，`exe_name=aria2-next.exe`）
  - `apps/web/src/pages/collect/_/CollectView.tsx`（批量 URL 输入）
  - `apps/web/src/api/types.ts`（镜像 DTO）
  - 设置页工具卡片（GPL-2.0 标注）

---

## 9. 验收

隔离方式：服务端 `MEDIAFORGE_DATA_DIR` 指向临时目录，aria2 托管目录随之隔离；不碰真实 Roaming 库。

| # | 项 | 预期 |
|---|---|---|
| 1 | 工具卡片显示 aria2-next + GPL-2.0 | ✅ |
| 2 | 首次下载按需安装 aria2-next 到托管目录 | ✅ |
| 3 | 贴 1 条 mp4 直链 → 下载完成 → 入库、缩略图/哈希正常 | ✅ |
| 4 | 贴 PDF/zip 直链 → 入库成 file 素材，无缩略图但不报错 | ✅ |
| 5 | 批量 20 条 → 同时 running ≤ 8，其余 waiting，完成后自动补位 | ✅ |
| 6 | 下载中暂停 → 进程结束；继续 → 从 `.aria2` 断点续传 | ✅ |
| 7 | 取消 → 不留孤儿进程/临时文件 | ✅ |
| 8 | 同 `source_url` 重复贴 → 跳过不发请求 | ✅ |
| 9 | 失败 URL（404/超时）→ failed 态，任务中心可见，可重试 | ✅ |
| 10 | 私网地址 / `file://` / header 注入 → 400 | ✅ |
| 11 | Windows 路径不含 `\\?\` 前缀，下载目录正确 | ✅ |
| 12 | 任务中心角标包含 aria2 任务，引擎字段正确 | ✅ |
| 13 | 浏览器扩展的 http 直链 route 仍走原链路，不受影响 | ✅ |

门禁：`pnpm --filter web build`、`lint` 0 error、`cargo build -p server` 通过。

---

## 10. 待拍板

1. **确认本迭代只做 HTTP 直链、BT/磁力放迭代 31**（推荐）——若要求一次到位，第 7 节的 4 个坑都要在迭代 30 解决，入库按「扫描输出目录批量 `process_file`」做；
2. **并发上限默认 8、单任务分段 8** 是否接受（设置页可调并发）；
3. **进度方案 A（只显示「下载中」）** 是否接受——若要精确百分比，需选 B（解析控制台）或 C（轮询文件大小）；
4. GPL-2.0 外置工具托管是否接受（照 FFmpeg 先例，不改主程序许可）。

> 以上确认后，把结论落成 ADR D-086 追加到 `docs/DECISIONS.md`，再开工。
