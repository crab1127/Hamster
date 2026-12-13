# 架构

## 1. 产品定位

MediaForge 是本机运行的素材库：

- 把本地目录、拖入文件、网页采集物统一成「素材」
- 用标签、物理文件夹（监控根）、虚拟文件夹、画板整理
- 用 FTS / 字幕 / CLIP / 文本向量检索
- 通过 yt-dlp / aria2 采集，通过 whisper 本地转写

不做云同步、不做账号体系；服务默认只监听 `127.0.0.1`。

## 2. 仓库结构

```
apps/
  desktop/             Tauri 2 壳：内嵌 server、托盘、对话框、内嵌浏览器 WebView、截图
  server/              Axum HTTP API + SQLite（library + binary）
  web/                 React 19 + Vite；页面文件即路由；只发 HTTP
  browser-extension/   Chromium MV3：侧栏嗅探与入库
packages/
  ui/                  @hdm/ui（shadcn 基础件）
  shared/              @hdm/shared（无业务语义的 hooks / utils）
  preview/             @hdm/preview（PDF / Office / Markdown 预览）
crates/
  api-contract/        路径常量 + 共享 DTO（契约唯一来源）
  model-runtime/       本地模型目录 / 下载 / 启用；外部工具（ffmpeg、yt-dlp、whisper、aria2）
```

依赖方向：

- `desktop → server → api-contract`
- `web → HTTP → server`；`web → @hdm/ui` / `@hdm/shared` / `@hdm/preview`
- `server` **不得**依赖 `tauri`
- `@hdm/shared` 可依赖 `@hdm/ui`，反向不行；二者都不依赖 `apps/*`

## 3. 三条硬约束

1. **desktop 不写业务。** 不在 Tauri command 里查库、拼业务规则。
2. **server 必须能独立启动。** `cargo run -p server` / `pnpm dev:server` 始终可用。
3. **web 只通过 HTTP 访问 server。** 页面里不允许 `invoke` 业务命令；唯一允许的 invoke 是解析服务地址（如 `get_server_url`）。

## 4. 运行时拓扑

```
┌──────────────────────────── Tauri 进程 ────────────────────────────┐
│  apps/desktop                                                      │
│    · 启动内嵌 server（端口 18321–18331）                            │
│    · 托盘 / 选文件 / 打开路径 / 通知                               │
│    · 内嵌 WebView（浏览器模块）+ 截图                               │
│         │                                                          │
│         ▼ HTTP                                                     │
│  apps/server (axum)  ◄──── apps/web（HashRouter）                  │
└────────────────────────────────────────────────────────────────────┘
         ▲
         │ HTTP（探测同一端口区间）
apps/browser-extension
```

- **内嵌模式**：桌面启动时 `ServerConfig::embedded_library(app_dir)`，在 `18321–18331` 找空闲口；扩展用同一区间发现服务。
- **独立模式**：`ServerConfig::from_env`，默认 `127.0.0.1:18321`，只试一个端口。
- 默认应用目录（Windows）：`%APPDATA%\mediaforge`。

## 5. 多库模型

物理多库：每个「库」是一个自包含目录；全局只登记「有哪些库」和跨库任务。

| 层级 | 位置 | 内容 |
|---|---|---|
| 全局库 | `{app_dir}/mediaforge.db` | `libraries`、`app_settings`、`analysis_jobs`、`download_tasks` |
| 库身份 | `{library_root}/library.json` | id、name、format_version、root（搬库后目录自证身份） |
| 库库 | `{library_root}/mediaforge.db` | assets、tags、文件夹、向量、字幕、画板… |
| 共享大资源 | `{app_dir}/models`、`{app_dir}/tools` | 模型与外部工具（不按库复制） |

HTTP 路由约定（见 `router.rs` 的 `rewire_library`）：

- **全局接口**（无库前缀）：`/api/libraries`、`/api/models`、`/api/tools`、`/api/collect*`、`/api/tasks`、`/api/downloads`…
- **库接口**：`/{library_id}/api/...` 被改写为 `/api/...` 并注入 `LibraryContext`
- **裸 `/api/...`**：落到「默认库」（`app_settings` 里的 `collect.default_library_id`），供扩展等无库上下文的客户端使用

零库时可启动；首次使用走 `/init` 创建或导入库。

## 6. 磁盘布局（单库）

```
{library_root}/
  library.json
  mediaforge.db
  assets/                 # storage_mode=managed 的托管文件
  thumbnails/{asset_id}/__preview.webp
  downloads/              # 采集落地，入库前
  imports/{yyyymm}/       # URL / 扩展导入
  subtitles/              # {asset_id}.{lang}.vtt
  tmp/asr/                # 转写临时（启动时可清理）
  scan-filter.txt         # 导入黑名单（gitignore 语法）
```

存储语义：

- **`reference`**：原地索引，`file_path` 指向库外用户文件；搬库不搬文件
- **`managed`**：文件在 `{library_root}/assets`，`rel_path` 相对库根；搬库随目录走

预览图：每个素材一张 `__preview.webp`（长边约 512）。接口仍可带 `?size=`，实现上统一返回这一张。

## 7. 桌面壳能力（非业务）

| Command / 能力 | 用途 |
|---|---|
| `get_server_url` | 前端拿 HTTP base |
| `pick_assets` | 选文件/目录 → 前端再 `POST /api/assets/scan` |
| `reveal_path` / `open_path` | 资源管理器 / 默认应用 |
| `notify` | 系统通知 |
| WebView CRUD / eval / mute | 内嵌浏览器模块 |
| `capture_webview_png` | 网页截图后交给 server |

托盘：显示窗口、添加素材（emit → 前端选路径扫描）、退出。

## 8. 外部工具与模型

由 `crates/model-runtime` 管理，安装到 `{app_dir}/tools` 与 `{app_dir}/models`。

| 工具 | 用途 |
|---|---|
| ffmpeg | 缩略图、媒体探测、ASR 抽音 |
| yt-dlp | 搜索 / probe / 下载 / 拉字幕 |
| aria2-next | 通用直链下载 |
| whisper.cpp | 本地转写 |

模型角色（目录级）：`embedding_clip`、`embedding_text`、`asr_whisper`、`llm_instruct`（按启用情况参与检索/转写）。
