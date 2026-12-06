# 迭代 18（阶段 G0-采集）：素材采集 —— yt-dlp 搜索与下载（含暂停 / 恢复）

> **状态**：✅ 完成（批次 1–5）
> **前置**：迭代 17（D-060 托管 yt-dlp / ffmpeg，本迭代直接消费）、02（`scanner::process_file` 入库）、09（侧栏已有 `/collect` 占位）
> **预计产出**：`/collect` 从占位页变成可用采集页；关键词搜索结果可直接一键下载；下载任务支持**暂停 / 继续 / 取消**，完成后自动入库出缩略图
> **ADR**：D-061

---

## 1. 目标

1. `/collect` 页支持**关键词搜索**（B 站为主），结果显示封面、标题、UP 主、时长、播放量。
2. 搜索结果与**粘贴直链**都能发起下载，可选画质（最佳 / ≤1080P / ≤720P / 仅音频）。
3. 下载任务有进度、速度与剩余时间，支持**暂停 → 继续**（复用已下载字节，不重下）与取消。
4. 下载完成后**自动入库**：走 `scanner::process_file`，缩略图 / 哈希 / 颜色任务照常入队。
5. 服务重启后，在途任务落到「已暂停」，用户点继续即可接着下。

## 2. 不在本轮范围

- 播放列表 / 合集批量下载（一次一个条目；搜索结果只是候选）
- 需要登录态的画质（大会员 1080P+、B 站高清）：本轮匿名，遇到缺失格式由 yt-dlp 自行降级
- 搜索结果的二次筛选（按播放量 / 时长排序、翻页）：只取首页 N 条
- 采集任务与「智能合集」联动
- 断点续传之外的加速（多线程分片、限速）
- YouTube 搜索的产品化：命令已支持 `ytsearch`，但本机网络不通，只做「明确报错」不做兜底

## 3. 实测结论（决定方案的依据）

这些是写代码前在本机用托管副本真跑出来的，不是查文档：

| 问题 | 实测结果 |
|---|---|
| `bilisearch3:猫` 裸跑 | **HTTP 412 Precondition Failed**，直接被风控 |
| 加 `Referer: https://www.bilibili.com/` + 浏览器 UA | **正常返回 3 条完整 JSON**（标题 / 时长 / UP 主 / 播放量 / 封面齐全） |
| `--flat-playlist` | 只返回 `id` + `url`，`title`/`duration`/`thumbnails` 全为 null → **搜索不能用 flat** |
| 非 flat 解析耗时 | 3 条约 5s，27 条约 22s（**顺序**，约 0.8s/条）→ 必须限制条数 |
| `ytsearch` | 无任何输出（网络不可达），需按失败处理 |
| B 站**单视频**解析 | 正常（`BV1GJ411x7h7` 元数据完整），说明下载链路与本机网络没问题 |
| 下载中断 | `timeout 12` 杀掉进程后留下 `BV1GJ411x7h7.f100022.mp4.part`（1,488,595 B） |
| 续传 | 再跑同一命令输出 `Resuming download at byte 1488595`，最终合并出 9,617,090 B 的 mp4 |
| `--progress-template` | 每行可拿到 `status/filename/downloaded_bytes/total_bytes`，`total_bytes_estimate` 可能为 `NA` |
| `--print after_move:filepath` | 输出**最终绝对路径**（合并后），无需 glob |
| `--ffmpeg-location <bin 目录>` | DASH 音视频合并成功 |

## 4. 技术要点（D-061）

| 项 | 选择 |
|---|---|
| 引擎 | 只用 yt-dlp 子进程，不自己写站点解析；搜索也走 yt-dlp（`bilisearch:` / `ytsearch:`） |
| 搜索头 | 内置下发 `Referer: https://www.bilibili.com/` + 固定浏览器 UA，**不做成用户配置项**（这是绕 412 的最低成本，暴露给用户只会增加出错面） |
| 搜索条数 | 默认 8，上限 20；5 分钟内存缓存（key = provider+关键词+条数） |
| 暂停 | 杀掉**进程树**（`taskkill /T /F`）；yt-dlp 的 `.part` 天然就是断点 |
| 恢复 | 同命令重跑（`--continue` 是默认行为），从已下载字节继续 |
| 任务表 | 新建 `download_tasks`，不复用 `analysis_jobs`（后者 `asset_id NOT NULL`，下载发生在素材存在之前） |
| 状态机 | `queued → preparing → downloading → completed`，另有 `paused` / `failed` / `cancelled` |
| 重启恢复 | 在途（`preparing`/`downloading`）→ `paused`，**不记失败**（与 D-021 的 running 记一次尝试不同：下载有 `.part`，重试零成本） |
| 进度 | 只进内存 `HashMap`，每 2s 或状态变化才落库（否则每 100ms 一行进度会打爆单写信号量） |
| 进度单调 | `bytes_total` 取「已知总量的滚动最大」，`progress` 取高水位，避免多格式文件出现 100%→80% 倒退 |
| 入库 | 下载完成后 `scanner::process_file`，写入 `asset_id` |
| 目录 | `{data_dir}/downloads`，输出模板固定 `%(id)s.%(ext)s` |
| 输入校验 | URL 必须是 http/https 且不以 `-` 开头（防被当成 yt-dlp 选项，含 `--exec`） |

### 为什么不用「挂起进程」实现暂停

Windows 没有 `SIGSTOP`，`NtSuspendProcess` 属于未文档化 API；而且挂起会一直占着连接与文件句柄，用户放着不管就是泄漏。杀进程 + `.part` 续传是 yt-dlp 官方路径，跨平台一致。

### 为什么进度不直接落库

`Db::write()` 是 `Semaphore(1)` 串行写。yt-dlp 默认每 ~100ms 打一行进度，2 个并发任务就是每秒 20 次写事务，会与扫描 / 缩略图任务抢锁。所以内存是唯一事实源，DB 只是「重启后的快照」，接口返回时用内存值覆盖。

### 与迭代 17 的关系

17 只负责「把 yt-dlp 装好」，本迭代是它的第一个业务消费者。`ToolManager` 每次任务执行时解析路径（D-060 已定的语义），所以**下载到一半用户在设置页更新了 yt-dlp，下一次继续就会用新版本**，无需重启。

---

## 5. 批次

| # | 内容 | 状态 |
|---|---|---|
| 1 | 文档 + 契约（`/api/collect*` 与 DTO）+ `model-runtime/ytdlp`（参数构建 / 输出解析，纯函数可测） | ✅ |
| 2 | 搜索接口（真跑 B 站，缺工具时明确报错，短时缓存） | ✅ |
| 3 | 下载任务：`0006_download_tasks.sql`、进程注册表、暂停/恢复/取消、进度节流、重启恢复、入库 | ✅ |
| 4 | 前端：`/collect` 采集页（搜索 → 结果 → 下载；任务列表带暂停/继续/取消） | ✅ |
| 5 | 端到端：搜索 → 下载 → 暂停 → 继续 → 完成入库 → 缩略图，headless 点击验收 | ✅ |

## 6. 验收

- [x] 搜索命中且字段完整（标题 / 时长 / UP 主 / 封面 / 播放量）
- [x] 裸跑 412 的场景被内置头解决（对照组：去掉头仍 412）
- [x] 下载中暂停 → 记录 `paused`，进程退出，`.part` 保留
- [x] 继续 → 日志出现 `Resuming download at byte N`，N > 0
- [x] 重复暂停/继续不产生第二个进程（同任务同一时刻只有 1 个）
- [x] 取消 → 记录 `cancelled`，`.part` 与半成品清理
- [x] 完成 → `file_path` 有值，`scanner::process_file` 入库，`asset_id` 回填，缩略图任务 `done`
- [x] 服务重启 → 在途任务变 `paused`，点继续能接着下
- [x] yt-dlp 缺失 → 409 `TOOL_NOT_READY`，提示去设置页安装
- [x] 非法 URL（`--exec`、`file://`）被拒 400
- [x] 并发上限生效（第 3 个任务排队 `queued`）

## 7. 验证记录（2026-12-06）

详见 [`docs/reports/2026-12-06-迭代18-素材采集验证.md`](../reports/2026-12-06-迭代18-素材采集验证.md)。

- 搜索 3 条 4.99s，字段齐全；`bilisearchN` 的 N **不是硬上限**（实测 `bilisearch10` 返回 27 条），服务端解析后再 `take(limit)` 截断。
- 暂停在 70.1%（79,690,752 B），继续首帧字节数与 `.part` 完全一致；重启后进度保留 10,224,640 B 继续跑通。
- 并发上限生效（3 个任务 → 2 downloading + 1 queued）；取消后 `.part` 零残留。
- 下载 203,830,202 B 的 mp4 自动入库，缩略图 `small` 200 / 15,852 B。
- 前端 CDP 23/23；门禁：contract 4 / model-runtime 31 / server 181、clippy 0 warning、lint 0 error。

## 8. 后续

- 播放列表 / 收藏夹批量采集
- 登录态（cookies）接入，解锁高清
- 搜索结果翻页与排序
- 采集来源标签自动打（把 provider / UP 主写成标签，便于回找）
