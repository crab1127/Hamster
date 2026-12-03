# 服务端与契约

> 什么时候读：新增 / 修改接口、动 DTO、路由、CORS、服务端测试时；**函数或文件变长、需要拆模块时也读这里**。

## 契约规则

`crates/api-contract/src/lib.rs` 是前后端契约的唯一事实来源。

```rust
pub const ASSETS_PATH: &str = "/api/assets";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AssetSummary {
    pub id: String,
    pub name: String,
}
```

- 所有 HTTP 路径统一以 `/api` 开头，并在这里定义常量。
- DTO 只放传输结构，不放业务方法、不放数据库实体。
- 字段命名用 `snake_case`，前端类型保持同名，减少映射成本。

## 新增路由

在 `apps/server/src/router.rs` 的 `build_router` 中注册：

```rust
.route(ASSETS_PATH, get(list_assets))

async fn list_assets() -> Json<Vec<AssetSummary>> {
    Json(vec![])
}
```

- 路由必须在 `.layer(cors)` 之前注册。
- `build_router` 返回 `Result<Router, ConfigError>`，启动前会先校验配置。
- handler 保持薄；业务变复杂后按业务域抽到 `apps/server/src/<domain>/`（如素材域固定用 `assets/`），不要把所有逻辑堆进 `router.rs`。参数多时用结构体承载，别堆一串 `bool`。
- 需要共享状态时用 `axum::extract::State` 注入，不要在 handler 里读全局静态变量。
- 新增依赖优先复用已有 crate；引入 `sqlx` / `reqwest` 等要评估是否影响独立部署。
- 服务端不允许依赖 `tauri`。

## 配置

- 配置只从 `ServerConfig` 读，不要在 handler 里散落 `std::env::var`。
- 新增配置项要同时更新 `ServerConfig`、`from_env`、`validate` 和本目录文档。
- `ServerConfig::embedded()` 用于 Tauri 内嵌，`from_env()` 用于独立部署。

## 错误与日志

当前模板还没有统一错误模型和 tracing，新增功能时按这个方向补，不要继续扩散裸 `Json` 和 `println!`：

- 错误：加 `ApiError` 并实现 `IntoResponse`，返回统一的 `{ code, message }`。用 `?` 传播，不要 `unwrap()`。
- 日志：用 `tracing` + `tower-http` 的 `TraceLayer`，不要用 `println!` 堆日志。
- 新路由要考虑：CORS、错误码、空输入、超时、请求体大小。
- 加锁顺序、超时、外部服务不可用时的降级策略，要在旁边写注释说明原因。

## 测试

```bash
cargo test -p server
```

- 配置校验已有单测，改 `validate` 时同步更新。
- `build_router` 与 `start` 分离，路由可以用 `tower::ServiceExt::oneshot` 或 `axum-test` 直接测，不需要真的监听端口。
