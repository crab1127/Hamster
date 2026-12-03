# 新增业务功能：标准流程

> 什么时候读：要端到端加一个功能时。先扫一遍顺序，再按需读 `backend.md` / `frontend.md` 的具体规则。

以「资产列表」为例，严格按顺序改，避免契约漂移。

## 第 1 步：定义契约

`crates/api-contract/src/lib.rs`：

```rust
pub const ASSETS_PATH: &str = "/api/assets";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AssetSummary {
    pub id: String,
    pub name: String,
}
```

## 第 2 步：实现服务端

`apps/server/src/router.rs`：

```rust
.route(ASSETS_PATH, get(list_assets))

async fn list_assets() -> Json<Vec<AssetSummary>> {
    Json(vec![])
}
```

业务变复杂就按域抽到 `apps/server/src/<domain>/`（素材域用 `assets/`），handler 只做参数校验和调用。

## 第 3 步：同步前端类型

`apps/web/src/api/types.ts` 手写对应接口：

```ts
export interface AssetSummary {
  id: string;
  name: string;
}
```

## 第 4 步：加到 API 客户端

`apps/web/src/api/client.ts`：

```ts
export const api = {
  // ...
  assets: () => apiFetch<AssetSummary[]>(`${API_PREFIX}/assets`),
};
```

## 第 5 步：写页面

新建 `apps/web/src/pages/assets.tsx`，即自动生成 `/assets` 路由。

- 用 `import { api } from "@/api/client"`。
- 数据请求优先用 TanStack Query。
- 补加载态和错误态。

## 第 6 步：验证

```bash
pnpm check:rust
pnpm test:rust
pnpm --filter web build
# 独立起服务端后冒烟
curl http://127.0.0.1:3000/api/assets
```

## 收尾

- 契约、服务端、前端类型三处必须一致。
- 新接口用 `curl` 验一次成功路径和一个错误路径。
- 在 `.workbuddy/memory/YYYY-MM-DD.md` 记一笔：改了什么、为什么、验证结果。
