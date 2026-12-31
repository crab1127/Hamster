# 开发指南

更细的 Agent 路由与检查清单见 [`.agent.md`](../.agent.md)。

## 1. 环境

- Node / pnpm（workspace：`apps/*`、`packages/*`）
- Rust toolchain（workspace：`apps/desktop`、`apps/server`、`crates/*`）
- 桌面开发需要本机 Tauri 2 依赖（见 Tauri 官方前置）

```bash
pnpm install
```

## 2. 常用命令

| 目的 | 命令 |
|---|---|
| 桌面（壳 + 内嵌 server + 前端热更） | `pnpm dev:desktop` |
| 仅服务端 | `pnpm dev:server` |
| 仅前端（浏览器） | `pnpm dev:web` |
| 浏览器扩展 | `pnpm dev:ext` / `pnpm build:ext` |
| Rust check / test | `pnpm check:rust` / `pnpm test:rust` |
| 前端构建 | `pnpm --filter web build` |
| 服务端 release | `pnpm build:server` |
| 独立 server（嵌入网页 UI） | `pnpm pack:server` → `dist/server/<os-arch>/` |
| Docker 镜像 | `pnpm docker:build` / `docker compose up -d --build`（见 [deploy.md](./deploy.md)） |
| 桌面打包 | `pnpm pack` / `pnpm pack:win` / `pnpm pack:msi` |
| 公开发布 | 改 `apps/desktop/tauri.conf.json` 的 `version`，打 `v*` tag 推到 GitHub；见 [deploy.md](./deploy.md) |

`apps/desktop/generated/sniff-overlay.js` 是 `build:inject` 产物，已 git 忽略，每次构建自动覆盖。全新 clone 后若直接跑桌面 Rust 命令（`cargo tauri dev` / `cargo check --workspace`），需先执行 `pnpm --filter web build:inject` 生成该文件，否则 `include_str!` 找不到文件；日常开发由 `pnpm dev:web` 的 inject watch 负责持续生成。

## 3. 改功能时的落点

| 改动 | 落点 |
|---|---|
| 新接口 / DTO | `crates/api-contract` → `apps/server` → `apps/web/src/api` |
| 表结构 | 新增 `migrations/global|library/000N_*.sql`，**不改**已落地基线 |
| 页面 | `apps/web/src/pages/...`；业务组件就近 `_/` |
| 系统能力（选文件、WebView） | `apps/desktop/src/commands/`，业务仍回 HTTP |
| 模型 / 工具安装逻辑 | `crates/model-runtime` + server 的 `local_models` / `local_tools` |
| UI 基础件 | `pnpm ui:add` 写入 `packages/ui`，不手写重复组件 |

## 4. 风格与边界

- 注释用中文，写原因与约束，不复述代码
- 实现保持简单；复杂逻辑拆模块，不堆在页面或 Tauri command
- 不把业务写进 desktop；不让 server 依赖 tauri
- 不删除 `.workbuddy/`，不手改 `apps/desktop/gen/`

## 5. 提交前最低检查

- [ ] `pnpm check:rust`
- [ ] `pnpm test:rust`（相关包）
- [ ] `pnpm --filter web build`
- [ ] 新接口用 curl 或 UI 冒烟
- [ ] 契约三处同步
- [ ] 无新增无调用方的兼容分支；旧路径在同任务内删掉（见 [`.agent.md` §7](../.agent.md)）
- [ ] 行为若已写入 docs，已按 [`.agent.md` §8](../.agent.md) 同步
