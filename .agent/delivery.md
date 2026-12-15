# 构建、部署与已知坑

> 什么时候读：打包、独立部署、上线、排查构建/运行异常时。

## 桌面打包

```bash
pnpm prepare:bundle   # 编 hdm-mcp + 浏览器扩展 → apps/desktop/binaries & resources
pnpm pack             # 先 prepare:bundle，再 tauri build（当前平台全部格式）
pnpm pack:win         # NSIS
pnpm pack:msi         # MSI
pnpm pack:debug       # debug 包
```

`prepare:bundle` 会：

1. `cargo build -p hdm-mcp --release`，拷到 `apps/desktop/binaries/hdm-mcp-$TRIPLE[.exe]`（`bundle.externalBin`）
2. `pnpm --filter browser-extension build`，拷到 `apps/desktop/resources/browser-extension/`（`$RESOURCE/browser-extension`）

产物在 `target/release/bundle/` 下。安装后：设置 → 关于可复制 MCP 绝对路径、打开扩展目录。

## 服务端独立部署

```bash
pnpm build:server
HDM_SERVER_HOST=0.0.0.0 \
HDM_SERVER_PORT=8080 \
HDM_SERVER_CORS_ORIGIN=https://app.example.com \
./target/release/server
```

Windows 下二进制是 `target/release/server.exe`。

- 生产环境把 `HDM_SERVER_CORS_ORIGIN` 收紧到具体域名，不要留 `*`。
- 多个来源用逗号分隔。
- 服务端不服务前端静态文件；前端由 Nginx / CDN / Tauri 自己托管。

### 远程 MCP（Streamable HTTP）

独立部署后 Agent 不要用桌面 `hdm-mcp` 的本机探活，应配：

```json
{
  "mcpServers": {
    "hdm-assets": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

- 端点：`POST /mcp`（`MCP_PATH`），JSON-RPC；`initialize` 响应带 `Mcp-Session-Id`。
- 无 Origin 的客户端（多数 Agent）直接放行；带 Origin 时须为本机或 CORS 白名单。
- 工具与 stdio 版相同（`crates/mcp-core`）：`health` / `list_libraries` / `search_assets` / `get_asset`。
- 本机仍可用 stdio：`HDM_API_BASE_URL=http://host:port HDM_MCP_NO_AUTOSTART=1 hdm-mcp`。

## 前端浏览器部署

1. `pnpm --filter web build` 生成 `apps/web/dist`。
2. 用 Nginx / CDN 托管 `dist`。
3. 把 `/api` 反向代理到服务端，或构建时设 `VITE_API_BASE_URL`。

## 桌面端远程模式（尚未实现）

当前 `apps/desktop/src/lib.rs` 始终 `ServerConfig::embedded()`，桌面端只能连内嵌服务。

要做“桌面端连远程服务端”，需要加类似 `HDM_DESKTOP_SERVER_URL` 的配置：有值时跳过内嵌启动，`get_server_url` 直接返回远程地址，同时把远程域名加进 Tauri 的 `connect-src`，并补鉴权。不要以为现在已经有这个能力。

## 已知坑

1. **`profile.release` 必须在 workspace 根。** 放在 `apps/desktop/Cargo.toml` 会被 Cargo 忽略并告警。
2. **axum 0.8 的 `WithGracefulShutdown` 实现的是 `IntoFuture`，不是 `Future`。** 所以 `server_lib::start` 里包了一层 `async move { ... .await }`，不要“简化”掉。
3. **TypeScript 会把 `const user = null` 收窄成 `never`。** `protectedRoute.tsx` 因此用函数返回 `CurrentUser | null`，不要改回直接赋值。
4. **Tauri 动态端口。** 不要在 web 里写死 `127.0.0.1:3000` 给桌面端用；桌面端必须走 `get_server_url`。
5. **浏览器开发需要单独起服务端。** `pnpm dev:web` 不会启动 Rust 服务，先 `pnpm dev:server`。
6. **`Cargo.lock` 已纳入版本控制。** 不要重新加回 `.gitignore`，否则依赖版本会漂移。
7. **陈旧脚本。** 根 `pack:ps1`、`fetch:everything` 指向不存在的 `apps/desktop/scripts/`，不要依赖；要么补脚本，要么删掉。
8. **`apps/web/dist` 是构建产物**，由 Tauri 的 `frontendDist` 引用，不要手改。
9. **不要删除 `pages/404.tsx`。** 未知路径靠它承接，删掉后 `*` 会循环重定向到 `/404`。
10. **CORS 非法配置会启动失败。** 多来源用逗号分隔，`*` 只能单独使用；这是有意为之，不要改回静默兜底。

## 提交前完整检查清单

- [ ] `pnpm check:rust` 通过
- [ ] `pnpm test:rust` 通过
- [ ] `pnpm --filter web build` 通过
- [ ] `pnpm --filter web lint` 无新增错误
- [ ] 新接口用 `curl` 冒烟过（health / 新路由 / CORS 预检）
- [ ] `cargo run -p server` 能独立启动
- [ ] 没有把业务逻辑写进 `apps/desktop`
- [ ] 契约、服务端、前端类型三处一致
- [ ] 没有硬编码服务地址或端口
- [ ] 没有提交 `target/`、`dist/`、`node_modules/`
