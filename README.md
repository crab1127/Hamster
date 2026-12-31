# 仓鼠

英文名 **Hamster**。本地优先的媒体素材库：把本地文件和网页采集物收进库里，用标签、文件夹和画板整理，支持全文 / 语义检索、采集下载、字幕与转写。

数据默认留在本机，不做云同步。

- 源码主仓：[github.com/crab1127/Hamster](https://github.com/crab1127/Hamster)
- 国内镜像：[gitee.com/haoduomi/hdm-assets](https://gitee.com/haoduomi/hdm-assets)

## 下载与安装

正式安装包、独立服务端和浏览器扩展都发在 GitHub Releases：

**[github.com/crab1127/Hamster/releases](https://github.com/crab1127/Hamster/releases)**

| 用途 | 选哪个文件 |
|---|---|
| Windows 桌面版 | `Hamster_*_x64-setup.exe` 或 `.msi` |
| macOS 桌面版 | `.dmg` |
| Linux 桌面版 | `.AppImage` 或 `.deb` |
| 无桌面壳的服务端 | `hamster-server-<系统>-<架构>.zip` |
| Chromium 扩展（开发者模式加载） | `hamster-browser-extension.zip` |
| Docker / NAS | `ghcr.io/crab1127/hamster:<版本>` |

访问 GitHub 较慢时，可给下载地址加加速前缀，例如 `https://gh-proxy.com/` + 原 GitHub 链接。

当前安装包**尚未做 Windows / macOS 代码签名**。Windows 可能出现 SmartScreen 提示，macOS 可能提示无法验证开发者；确认来源是本仓库 Releases 后再打开。

桌面版启动后使用内嵌服务。独立服务端启动后，浏览器打开 `http://127.0.0.1:18321`。Docker / NAS 部署见 [docs/deploy.md](./docs/deploy.md)。

## 能做什么

- 多库：扫描目录、拖拽入库、监控文件夹、哈希去重
- 整理：标签、物理 / 虚拟文件夹、画板、回收站
- 检索：全文、筛选、CLIP 以图 / 语义搜索、字幕检索
- 采集：yt-dlp / aria2 下载，浏览器扩展嗅探入库
- 字幕：原站字幕、本地 whisper 转写

完整能力以 [docs/features.md](./docs/features.md) 为准。

## 从源码运行

需要 Node.js、pnpm、Rust，以及 [Tauri 2 前置依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install
pnpm dev:desktop
```

更多命令见 [docs/development.md](./docs/development.md)。

## 发布新版本

1. 把 `apps/desktop/tauri.conf.json` 里的 `version` 改成新版本号  
2. 提交后打 tag 并推到 GitHub：

```bash
git tag v0.1.0
git push github v0.1.0
```

GitHub Actions 会编译 Windows / macOS / Linux 安装包、独立服务端、浏览器扩展，并推送 Docker 镜像。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/README.md](./docs/README.md) | 文档地图 |
| [docs/deploy.md](./docs/deploy.md) | 独立部署、Docker、NAS、GitHub 分发 |
| [docs/architecture.md](./docs/architecture.md) | 仓库结构与进程边界 |
| [docs/development.md](./docs/development.md) | 本地开发 |

## 许可证

[MIT](./LICENSE)
