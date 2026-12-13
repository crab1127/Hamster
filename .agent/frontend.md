# 前端

> 什么时候读：新增页面、发请求、改路由、动状态或 UI 约定时；**组件变大、需要拆分时也读这里**。

## 路由约定

`apps/web/src/router/routeGenerator.ts` 按文件路径自动生成路由，规则对标 Next.js Pages Router：

| 文件 | 路由 |
| --- | --- |
| `pages/index.tsx` | `/index`，同时 `/` 自动重定向过来 |
| `pages/settings.tsx` | `/settings` |
| `pages/assets/[id].tsx` | `/assets/:id` |
| `pages/docs/[...slug].tsx` | `/docs/*`，至少一段 |
| `pages/docs/[[...slug]].tsx` | `/docs/*`，零段或多段 |
| `pages/(admin)/users.tsx` | `/users`，`(group)` 不进 URL |
| `pages/assets/_layout.tsx` | 作为 `/assets` 的布局 |
| `pages/assets/user.@.tsx` | `/assets/user`，跳过全部祖先布局 |
| `pages/assets/library/user.@1.tsx` | `/assets/library/user`，跳过 1 个祖先布局 |
| `pages/_components/foo.tsx` | 不生成路由（`_` 开头） |

补充：

- `404` 不是路由页面：`./*` 与实际未知子路径都就地渲染 `components/NotFound.tsx`，不跳 `/404`，所以也不存在重定向循环。
- 应用默认无鉴权（`docs/decisions.md` #14），没有 `403` 页、也没有登录页；`router/pageRoute.tsx` 只负责懒加载 + `meta.title` + keepAlive，不做角色/权限判断。将来要接鉴权，只改这一个组件。
- 通配符必须在路径末尾，且只能有一个。
- 不要手写路由表；新增页面就新增文件。
- `.@` / `.@N` 只写在**文件名**上，URL 不变；`N` 按 `_layout` 层数计，不是路径段。同一路径不要同时存在带/不带标记的文件。

## API 调用

`apps/web/src/api/client.ts` 是唯一的 HTTP 出口：

- 桌面端：`invoke("get_server_url")` 拿地址，`OnceCell` 缓存。
- 浏览器：走相对路径 `/api`，由 Vite 代理或同源反向代理转发；也可用 `VITE_API_BASE_URL` 指向完整地址。
- **页面里禁止直接 `fetch`**，一律走 `apiFetch`，这样地址解析、错误处理、请求头只有一处。
- 新增接口时同步 `src/api/types.ts`，Rust DTO 是唯一事实来源。
- 不要新增第二套 HTTP 客户端（axios / ky 等），除非有明确理由并全量迁移。

## 页面

- 新建 `apps/web/src/pages/assets.tsx` 即自动生成 `/assets` 路由。
- 数据请求优先用 TanStack Query（`QueryClientProvider` 已在 `App.tsx` 装配）；简单一次性请求可以用 `useEffect`。
- 新页面要有加载态和错误态，不要只写成功路径。

## 组件拆分

拆分原则见根手册第 6 节，这里只说往哪拆：

- 请求、轮询、表单状态、派生数据进 `useXxx`，页面里不要出现 `useEffect` 里套 `fetch`。
- 列表项、表单项、工具栏、空态 / 错误态各自成组件；loading / error / empty / data 各写一个小组件，页面主体只做分发。
- props 数量多或满是 `isXxx` 布尔开关，说明它干了多件事，按角色拆。
- 同一段 UI 先留在页面 `_components/`，跨页面复用了再按下面的表判断放哪。

## 组件放哪

关键分界是**有没有业务语义**，不是复用次数。

| 位置 | 放什么 | 判断标准 |
| --- | --- | --- |
| `packages/ui` | shadcn 基础件 | 用 CLI 添加，不手写 |
| `packages/shared/component` | **纯组件** | 只用 props 和 `@hdm/ui`，换个项目能原样用 |
| `apps/web/src/components` | 跨页面复用的**业务组件** | 带业务语义，可以依赖 API 类型、store、业务规则 |
| `pages/**/_components` | 页面私有组件 | 只服务一个页面（`_` 开头不会被当成路由） |

- 复用次数多**不代表**能进 `packages/shared`：`AssetCard`、`UserPicker` 这类离开本业务就没意义的，即使十个页面在用，也放 `apps/web/src/components`。
- 反过来，`EmptyState`、`CopyButton`、`RelativeTime` 这种只要 props 就能活的，放 `packages/shared/component`。
- `shared` 其余子目录同理只收"纯"的：`hook/` 通用 hook、`config/` 常量与枚举、`util/` 纯函数。
- 导入：`@hdm/ui/components/*`（shadcn 原子件）、`@/components/asset-card`（业务组件）、`@hdm/shared/component`、`@hdm/shared/util/format`。

## 工程约定

- 路径别名 `@/` 指向 `apps/web/src`。
- TypeScript 已开启 `strict`，不要关闭；新代码必须通过 `pnpm --filter web build`。
- 格式化遵循 `.prettierrc`：**无分号、双引号、2 空格、80 列**。
- 类型导入用 `import type`（`verbatimModuleSyntax` 已开启）。
- 全局状态用 Zustand，服务端数据用 TanStack Query，表单校验用 Zod。
