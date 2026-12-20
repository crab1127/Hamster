# 架构与运行时

> 什么时候读：改启动流程、端口、CORS、环境变量、依赖方向时。

## 依赖方向

```
apps/desktop ──(Rust path dep)──> apps/server ──> crates/api-contract
      │                                │
      └── 启动 / 关闭 / 提供地址          └── 业务实现

apps/web ──(HTTP /api/*)──> apps/server
     └── 类型手写对齐 crates/api-contract
```

`apps/server` **不允许**依赖 `tauri`。这条边界保证服务端可以单独部署。

## 目录职责

```
apps/
  desktop/                 Tauri 2 桌面壳
    src/main.rs            二进制入口，调用 desktop_lib::run()
    src/lib.rs             启动内嵌服务、get_server_url 命令、退出时优雅关闭
    tauri.conf.json        窗口 / 构建 / 打包 / CSP
    capabilities/          权限声明
  server/                  axum 服务端
    src/lib.rs             start(config, shutdown_rx) —— 校验、绑定并返回 serve future
    src/config.rs          ServerConfig（embedded / from_env）+ 校验
    src/router.rs          所有路由注册 + CORS
    src/main.rs            独立部署入口（ctrl-c 优雅退出）
  web/                     React 前端
    src/api/client.ts      唯一的 HTTP 出口
    src/api/types.ts       与 api-contract 对齐的 TS 类型
    src/components/        跨页面复用的业务组件（带业务语义）
    src/pages/             文件即路由
    src/router/            自动路由生成器
    vite.config.ts         /api 代理
packages/
  ui/                      @hdm/ui：shadcn 基础件（Base UI / Tailwind），CLI 添加，不手写
  shared/                  @hdm/shared：纯代码，无业务语义
    src/component/         纯组件：只用 props 和 @hdm/ui，换项目可原样复用
    src/hook/              通用 React hook
    src/config/            常量、枚举、字段映射
    src/util/              无副作用的纯函数
crates/
  api-contract/            Rust DTO 与路径常量，前后端契约的唯一事实来源
```

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面 | Tauri 2 |
| 服务端 | Rust 2021、axum 0.8、tokio 1、tower-http 0.6（CORS） |
| 前端 | React 19、Vite 8、TypeScript 7、react-router-dom 7 |
| 状态 / 数据 | Zustand、TanStack Query（已在 App 装配）、Zod |
| UI | Tailwind CSS 4、`@hdm/ui`（shadcn / Base UI） |
| 包管理 | pnpm workspace + Cargo workspace |

## 服务端地址链路

这是本项目最关键的一条链路，改启动逻辑前务必理解：

1. `apps/desktop/src/lib.rs` 调用 `ServerConfig::embedded_library(app_dir)`：`127.0.0.1`，端口从 **18321** 起。
2. `server_lib::start` 先校验配置，再按 `port_candidates()` 依次 `TcpListener::bind`——被占用就试 18322…18331，**不是**端口 `0` 系统随机分配。端口必须可预测：浏览器扩展只能在 18321–18331 这段区间探测（配置见 `config.rs` 的 `EMBEDDED_PORT_START` / `EMBEDDED_PORT_ATTEMPTS` 与扩展侧 `shared/config.ts`，两边改动要同步）。
3. `start` 返回 `(实际 SocketAddr, serve future)`；`lib.rs` 把地址存进 Tauri 状态，serve future 在 Tauri 的 async runtime 上跑。
4. 前端 `getApiBaseUrl()`（`apps/web/src/api/client.ts`）在 Tauri 环境执行 `invoke("get_server_url")` 拿到 `http://127.0.0.1:<端口>`，用 `Promise` 缓存；浏览器环境走 `VITE_API_BASE_URL` 或相对路径。
5. 窗口退出（`RunEvent::Exit`）时发 shutdown 信号，axum 等现有请求处理完再退出，并关闭连接池让 WAL checkpoint。

浏览器开发环境没有 Tauri IPC，走另一条路：

- 开发：`/api` 由 Vite 代理到本机服务端，前端用相对路径即可。
- 生产：同源反向代理 `/api` 到服务端，或设 `VITE_API_BASE_URL` 指向完整地址。

> 独立部署（`ServerConfig::from_env`）默认 `127.0.0.1:18321`，只试这一个端口、不漂移；端口被占用即启动失败。暴露到局域网/公网必须设 `HDM_AUTH_TOKEN`。

## 环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `HDM_SERVER_HOST` | 独立部署监听地址 | `127.0.0.1` |
| `HDM_SERVER_PORT` | 独立部署端口 | `18321` |
| `HDM_SERVER_CORS_ORIGIN` | 允许的来源，逗号分隔；`*` 表示全部 | `*` |
| `VITE_API_BASE_URL` | 前端请求的完整 base URL | 空（走相对路径 / 代理） |

> 端口 `0` 已不再使用：内嵌模式也从 18321 起按区间递增，保证扩展可预测地探测到服务。独立部署只试 `HDM_SERVER_PORT` 指定的单个端口，不漂移。

## CORS 规则

CORS 会在启动前校验，任何一条不满足都会启动失败：

- 来源不能为空。
- `*` 只能单独使用，不能和具体域名混用。
- 具体来源必须是 `http://`、`https://` 或 `tauri://` 开头。

这是有意为之，不要改回“非法值静默放开所有来源”。
