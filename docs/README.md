# 仓鼠（Hamster）文档

本地优先的媒体素材管理器：索引本地文件与网页采集物，用标签 / 文件夹 / 画板整理，支持全文与语义检索、采集下载、字幕与转写。

技术形态：**Tauri 2 桌面壳 + Axum 服务端 + React 前端**；业务逻辑全部在服务端，桌面壳只提供系统能力，前端只走 HTTP。

---

## 文档地图

| 文档 | 内容 |
|---|---|
| [architecture.md](./architecture.md) | 仓库结构、进程边界、多库模型、磁盘布局 |
| [features.md](./features.md) | 当前已实现能力（以代码为准） |
| [data-model.md](./data-model.md) | 全局库 / 库库表结构与关系 |
| [api.md](./api.md) | HTTP 面概览；契约以 `crates/api-contract` 为准 |
| [ui.md](./ui.md) | 界面信息架构与主要页面 |
| [development.md](./development.md) | 本地开发、命令、工程约定 |
| [deploy.md](./deploy.md) | 独立部署、Docker、NAS、GitHub 分发 |
| [release.md](./release.md) | 推送到 GitHub / Gitee，以及打标签发布 |
| [decisions.md](./decisions.md) | 当前仍生效的架构取舍 |

Agent 日常开发约束见仓库根目录 [`.agent.md`](../.agent.md) 与 `.agent/` 分册。

---

## 事实来源（避免文档再漂移）

| 内容 | 唯一权威 |
|---|---|
| 接口路径与 DTO | `crates/api-contract` |
| 表结构 | `apps/server/migrations/{global,library}/` |
| 路由注册 | `apps/server/src/router.rs`、`assets/routes.rs` |
| 端口与目录约定 | `apps/server/src/config.rs` |
| 独立部署 / Docker / NAS | [deploy.md](./deploy.md) |
| 前端页面 | `apps/web/src/pages/` |

文档描述现状；与代码冲突时以代码为准，并回改文档。

维护节奏与「何时必须改 docs」见 [`.agent.md` 第 8 节](../.agent.md)；防腐化 / 禁止兼容堆叠见同文件第 7 节。
