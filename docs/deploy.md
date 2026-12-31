# 独立部署（单文件 / Docker / NAS）

桌面安装包（`pnpm pack`）已内嵌服务端。本节描述**无桌面壳**的三种形态：它们共用同一个 `server` 二进制（网页 UI 编译进 exe）。

## 0. 从 GitHub 获取发行包

公开分发以 GitHub 为准：

- 源码：<https://github.com/crab1127/Hamster>
- 安装包 / 独立 server / 浏览器扩展：<https://github.com/crab1127/Hamster/releases>
- Docker 镜像：`ghcr.io/crab1127/hamster:<版本>`（同时打 `latest`）

打 `v*` tag 并推到 GitHub 后，`.github/workflows/release.yml` 会编译各平台产物并创建 **草稿** Release，确认附件齐全后再手动发布。Gitee（`haoduomi/hdm-assets`）只同步源码，不作为安装包下载源。

国内下载 GitHub 附件较慢时，可给 Releases 直链加加速前缀。

## 1. 本机单文件

```bash
pnpm pack:server
# → dist/server/<os>-<arch>/server[.exe]
```

启动后浏览器打开 `http://127.0.0.1:18321`。

配置：把同目录的 `.env.example` 复制为 `.env` 再改；启动时优先读**可执行文件同级**的 `.env`，其次当前工作目录。系统/终端里已设置的变量不会被 `.env` 覆盖。

常用环境变量（可写在 `.env` 或系统环境）：

| 变量 | 说明 |
|---|---|
| `HDM_SERVER_HOST` | 默认 `127.0.0.1`；局域网 / 容器用 `0.0.0.0` |
| `HDM_SERVER_PORT` | 默认 `18321` |
| `HDM_AUTH_TOKEN` | 访问口令；**暴露端口时必设** |
| `HDM_SERVER_CORS_ORIGIN` | CORS 白名单，逗号分隔；同源嵌 UI 时通常保持默认 `*` |
| `MEDIAFORGE_APP_DIR` | 全局数据（注册表、设置、模型、工具） |
| `MEDIAFORGE_DATA_DIR` | 未单独设 app 时的数据目录 |
| `MEDIAFORGE_WEB_DIR` | 覆盖嵌入的前端目录（可选） |
| `MEDIAFORGE_FFMPEG` | ffmpeg 路径（可选；镜像内已带） |

浏览器建库：填写**运行 server 的机器上**的绝对路径（没有系统目录选择框）。

## 2. Docker

```bash
docker compose up -d --build
```

或：

```bash
docker build -t hdm-server .
docker run --rm -p 18321:18321 \
  -e HDM_AUTH_TOKEN=change-me \
  -v hdm-data:/data \
  -v /path/to/photos:/media/photos \
  hdm-server
```

- 数据卷：`/data` → 全局库与模型  
- 素材：挂到 `/media/...`，建库时 root 填容器路径，例如 `/media/photos/work`  
- 健康检查：`GET /api/health`（无需口令）

## 3. NAS

不单独打 NAS 安装包。在群晖 Container Manager / 威联通 Container Station / Unraid / TrueNAS 中：

1. 构建或拉取与上文相同的镜像  
2. 端口映射 `18321`  
3. 卷：`数据目录 → /data`，`共享文件夹 → /media/...`  
4. 环境变量：`HDM_SERVER_HOST=0.0.0.0`，**`HDM_AUTH_TOKEN=...`**  
5. 浏览器打开 `http://<nas-ip>:18321`，输入口令，建库路径用容器内路径  

可选：在 NAS 反代（HTTPS）后面挂同一服务；鉴权仍建议保留应用内口令或反代 Basic Auth（不要两边都裸奔）。

## 4. 与桌面版的差异

| 能力 | 独立 server / Docker |
|---|---|
| 素材库 UI、检索、设置、任务 | ✅ |
| MCP `POST /mcp` | ✅ |
| 浏览器扩展连本机 API | ✅（注意鉴权与地址） |
| 系统目录选择 / 托盘 / 内嵌浏览器 | ❌ |
| `hdm-mcp` stdio sidecar | ❌（用 HTTP MCP） |

## 5. 安全提醒

决策约束：默认无鉴权且监听本机。Docker / NAS 一旦映射端口到局域网，**必须**设置 `HDM_AUTH_TOKEN`。口令通过 `Authorization: Bearer`、`X-HDM-Token` 或 Cookie `hdm_auth` 传递；网页版登录页会写入 Cookie，以便 `EventSource` 与图片请求也能通过。
