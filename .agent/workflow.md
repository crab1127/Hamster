# 新增业务功能：标准流程

> 什么时候读：要端到端加一个功能时。先扫一遍顺序，再按需读 `backend.md` / `frontend.md` 的具体规则。

以「标签管理」为例，严格按顺序改，避免契约漂移。

## 第 1 步：定义契约

在 `crates/api-contract/src/` 定义路径常量（统一放 `paths.rs`）与 DTO（按域分文件）：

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

## 第 2 步：实现服务端

在业务域的 `router()` 注册（如 `apps/server/src/assets/tags.rs`），handler 薄、用 `Result<_, ApiError>`；再由 `build_router` 的 `.merge(...)` 汇入（全局路由）或放入 `library_routes`（库内路由）：

```rust
pub fn router() -> Router<AppState> {
    Router::new().route(TAGS_PATH, get(list_tags).post(create_tag))
}

async fn list_tags(State(state): State<LibState>) -> Result<Json<Vec<TagDTO>>, ApiError> {
    // 参数校验 + 调 db，? 传播错误
}
```

业务变复杂按域拆分（素材域固定用 `assets/`），参数多时用结构体承载，别堆一串 `bool`。

## 第 3 步：同步前端类型

`apps/web/src/api/types.ts` 手写同名 interface（字段名与 Rust 一致）：

```ts
export interface TagDTO {
  id: string;
  name: string;
  color: string;
  asset_count: number;
}
```

改完跑 `pnpm check:contract` 自动比对两边的同名字段，防止漏改。

## 第 4 步：加到 API 客户端

`apps/web/src/api/client.ts` 的 `api` 对象里加方法（库内接口会由 `withLibrary` 自动补 `/{library_id}` 前缀）：

```ts
tags: () => apiFetch<TagDTO[]>(`${API_PREFIX}/tags`),
```

## 第 5 步：写页面

新建 `apps/web/src/pages/settings/...tsx`，即自动生成对应路由。

- 从 `@/api/client` 引入 `api`。
- 数据请求优先用 TanStack Query。
- 补加载态和错误态；文案走 i18n（中英成对提交）。

## 第 6 步：验证

```bash
pnpm check:rust
pnpm test:rust
pnpm --filter web build
pnpm check:guard          # i18n parity + 契约字段守卫
# 独立起服务端后冒烟（独立部署默认端口 18321，暴露局域网须设 HDM_AUTH_TOKEN）
curl http://127.0.0.1:18321/api/tags
```

## 收尾

- 契约、服务端、前端类型三处必须一致，`pnpm check:contract` 必须绿。
- 新文案中英成对，`pnpm check:i18n` 必须绿。
- 新接口用 `curl` 验一次成功路径和一个错误路径。
- 在 `.workbuddy/memory/YYYY-MM-DD.md` 记一笔：改了什么、为什么、验证结果。
