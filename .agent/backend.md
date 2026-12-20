# 服务端与契约

> 什么时候读：新增 / 修改接口、动 DTO、路由、CORS、服务端测试时；**函数或文件变长、需要拆模块时也读这里**。

## 契约规则

`crates/api-contract/src/` 是前后端契约的唯一事实来源（路径常量在 `paths.rs`，DTO 按域分文件，如 `asset.rs` / `tag.rs`；`lib.rs` 统一 re-export）。真实示例：

```rust
// paths.rs
pub const TAGS_PATH: &str = "/api/tags";

// tag.rs
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TagDTO {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub asset_count: i64,
}
```

- 所有 HTTP 路径统一以 `/api` 开头，并在这里定义常量。
- DTO 只放传输结构，不放业务方法、不放数据库实体。
- 字段命名用 `snake_case`，前端 `apps/web/src/api/types.ts` 保持同名（改完跑 `pnpm check:contract` 自动比对，防止漂移）。

## 新增路由

路由在各业务域的 `router()` 里注册（如 `apps/server/src/assets/routes.rs` / `collect/mod.rs`），再由 `apps/server/src/router.rs` 的 `build_router` 用 `.merge(...)` 汇入；不要把 handler 直接堆进 `build_router`。

```rust
// 在某个域的 router() 内
pub fn router() -> Router<AppState> {
    Router::new().route(TAGS_PATH, get(list_tags))
}

async fn list_tags(State(state): State<LibState>) -> Result<Json<Vec<TagDTO>>, ApiError> {
    // ...
}
```

- 全局路由（不绑库）merge 到 `build_router`；库内路由放进 `library_routes` 再由外壳中间件按 `/{library_id}/api/...` 前缀识别。
- CORS / 鉴权 / rewire 三层中间件在最外层用 `.layer(...)` 套上，注册域路由时不用管顺序。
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

统一错误模型和 tracing **已经就位**，新增功能直接复用，不要另起一套：

- 错误：`apps/server/src/error.rs` 的 `ApiError` 实现 `IntoResponse`，所有 handler 返回 `Result<_, ApiError>`，响应体统一为 `{ code, message, details }`（`crates/api-contract` 的 `ErrorResponse`）。用 `?` 传播，不要 `unwrap()`；内部错误用 `ApiError::Internal(anyhow)`，详情只进日志、release 不外泄。
- 日志：`tracing` + `tower-http` 的 `TraceLayer` 已在 `router.rs` 最外层装配，用 `tracing::{info,warn,error}!`，不要用 `println!` 堆日志。
- 新增错误变体时，`status()` 与 `code()` 两处 match 都要补，并优先复用 `docs/api.md` 里已有的错误码。
- 新路由要考虑：CORS、错误码、空输入、超时、请求体大小。
- 加锁顺序、超时、外部服务不可用时的降级策略，要在旁边写注释说明原因。

## 测试

```bash
cargo test -p server
```

- 配置校验已有单测，改 `validate` 时同步更新。
- `build_router` 与 `start` 分离，路由可以用 `tower::ServiceExt::oneshot` 或 `axum-test` 直接测，不需要真的监听端口。
