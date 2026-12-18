# burn 爬虫 QuickJS 架构重构（P1–P5）测试报告

- 日期：2026-12-18
- 范围：`packages/burn`（TS 源码与构建脚本）、`crates/burn`（QuickJS Runner）、`apps/desktop`（宿主注入）
- 目标阶段：P1 拆分、P2 构建链与 host 注入、P3 Rust 重构、P4 desktop 适配、P5 清理与验收

## 1. 结论

P1–P5 全部通过验收，无阻塞性缺陷遗留。核心链路（TS 去类型打包 → QuickJS 加载 → 单桥宿主调用 → 站点表达式调用）端到端可用；新增站点自动发现机制实测有效。

| 验收项 | 结果 |
|---|---|
| `pnpm build:burn` 构建产物 | ✅ 通过 |
| `cargo test -p hdm-burn` | ✅ 4/4 通过 |
| `cargo check -p desktop` | ✅ 通过 |
| `tsc --noEmit`（packages/burn） | ✅ 0 错误 |
| 新增 comic 站点自动发现/加载 | ✅ 通过（验证后已清理） |

## 2. 测试环境

| 项 | 值 |
|---|---|
| 操作系统 | Windows |
| 运行时 | Node.js + pnpm、Rust/Cargo |
| JS 引擎 | QuickJS（rquickjs 0.15，quickjs-ng，target es2023） |
| 构建工具 | esbuild（`transform` 用于站点，`build` 用于 runtime） |

## 3. 分阶段测试项与结果

### P1 拆分 `burn.ts` 为 `src/burn/`

| 检查项 | 方法 | 预期 | 结果 |
|---|---|---|---|
| 目录结构 | 检查 `packages/burn/src/burn/` | 含 types/host/errors/runtime/limiter/charset/node-host/rss/Burn/index 共 10 文件 | ✅ 一致 |
| 外部引用兼容 | `import "../burn"` 解析至 `index.ts` barrel | 站点/构建脚本零改动 | ✅ 通过 |
| 类型检查 | `tsc --noEmit` | 0 错误（含清理既有 5 个 TS6133） | ✅ 通过 |
| 构建回归 | `node scripts/build-quickjs.mjs` | 正常产出 runtime.js + bilibili.js | ✅ 通过 |
| 行为回归 | `cargo test -p hdm-burn` | 4 测试全过 | ✅ 通过 |

### P2 构建链与 host 注入

| 检查项 | 方法 | 预期 | 结果 |
|---|---|---|---|
| 旧文件清理 | 检查 `src/quickjs-entry.ts`、`src/sites.generated.ts` | 已删除，`gen-sites.mjs` 不再生成 TS 清单 | ✅ 通过 |
| 新宿主模块 | `src/quickjs-host.ts` | 单桥 `__host_call(type,payloadJson)`、迭代式 stringify、共享 cookie、`__host_random_bytes` | ✅ 与设计一致 |
| runtime 入口 | `build-quickjs.mjs` | 改为 esbuild stdin 内联，不落地临时入口文件 | ✅ 通过 |
| 根脚本 | 根 `package.json` | 新增 `build:burn` 可执行 | ✅ 通过 |
| 产物形态 | 检查 `crates/burn/script/` | 平铺无子目录；runtime.js 822K、bilibili.js 4.7K；未压缩；`class Brun extends Burn` 语义可读 | ✅ 通过 |
| 残留检查 | grep 旧桥符号 | 无 `__host_request` / `__BURN_RUNTIME__` / `registerSite` 残留 | ✅ 通过 |

### P3 Rust `crates/burn` 重构

| 检查项 | 方法 | 预期 | 结果 |
|---|---|---|---|
| 单桥注入 | `lib.rs` | 注入 `__host_call`（dispatch 到 request/webget/set_cookie）+ 同步 `__host_random_bytes` + `console` | ✅ 通过 |
| 注册表移除 | 站点 eval 逻辑 | `class Brun` 替换为 `Burn_<key>`，不再有 JS 注册表和 `invoke` 分发 | ✅ 通过 |
| 站点调用 | `invoke` 实现 | 拼表达式 `__BURN_CALL__(() => __BURN_CREATE__(Burn_<key>).method(args))` 并 await Promise | ✅ 通过 |
| 元数据计算 | `sites` / `categories` | 由 Rust 侧 `SITE_SCRIPTS` 直接计算 | ✅ 通过 |
| 集成测试 | `cargo test -p hdm-burn` | 4/4 通过 | ✅ 通过 |

测试明细：

| 测试用例 | 文件 | 结果 | 耗时 |
|---|---|---|---|
| `loads_bundle_and_lists_sites` | tests/runner.rs | ✅ | 0.26s（同组） |
| `sites_are_grouped_by_category` | tests/runner.rs | ✅ | 同上 |
| `request_bridge_is_used` | tests/runner.rs | ✅ | 同上 |
| `runner_is_send_sync` | tests/sendsync.rs | ✅ | 0.00s |

### P4 desktop 适配

| 检查项 | 方法 | 预期 | 结果 |
|---|---|---|---|
| 编译检查 | `cargo check -p desktop` | 通过，`BurnHost` 实现与 `burn_cmd.rs` 无需改动 | ✅ 通过 |
| 对外接口 | `burn_invoke(method, args)` | 签名与返回格式不变 | ✅ 保持一致 |

### P5 清理与最终验收

| 检查项 | 方法 | 预期 | 结果 |
|---|---|---|---|
| 新增站点实测 | 临时添加 `packages/burn/src/comic/probe.ts` → `pnpm build:burn` | 日志 `2 site(s): video/bilibili, comic/probe`，产出 `probe.js` | ✅ 通过 |
| 站点自动注册 | `cargo test -p hdm-burn --test runner sites_are_grouped_by_category` | `sites("comic")` 返回 `["probe"]`（测试在 comic 断言处失败即证明生效） | ✅ 通过 |
| 清理恢复 | 删除 probe.ts → 重建 | 产物仅剩 `runtime.js`、`bilibili.js` | ✅ 通过 |
| 全量回归 | 重建后执行全部检查 | build/test/check/tsc 全绿 | ✅ 通过 |

## 4. 过程中发现并修复的问题

| 问题 | 处理 |
|---|---|
| 拆分同步 `burn.ts` 时存在 5 个既有 TS6133 未使用符号报错 | 拆分时一并清理（`burn.ts` 4 处 + `bilibili.test.ts` 1 处），tsc 归零 |
| 站点脚本若用 bundle 会被 __defProp/__export 胶水破坏语义 | 站点改用 `esbuild.transform` + 后处理去 import/export，对齐参考项目 |
| 原 `quickjs-entry.ts` 承担 4 项职责导致耦合、`sites.generated.ts` 为死文件 | 职责重分配：host → `quickjs-host.ts`；全局基类 → 内联 core 入口；调用 → Rust 表达式；删除死文件 |
| 根 `package.json` 缺失 `build:burn` | P2 已补 |

## 5. 说明与遗留项

1. **异步桥保留**：`__host_call` 仍返回 `Promise<string>`，未照搬参考项目的同步 `sendMessage`。原因：`webget` 依赖 Tauri 主线程 + 隐藏 webview + oneshot 回传，同步桥存在死锁风险。
2. **base64 保留**：`decodeBytes` 需要原始字节做编码嗅探（GBK 等），未改为纯文本传输。
3. **`Burn` 主体未细拆**：约 1000 行，方法共享 `this.*` 状态，深拆风险高，暂保持单文件在 P1 范围内。
4. **HttpOnly Cookie**：`webget` 目前通过 `document.cookie` 获取，不含 HttpOnly；如需完整 Cookie 需走 WebView2 `CookieManager`，属后续增强。
5. **构建产物随二进制**：站点脚本经 `include_str!` 编译进 Rust 二进制，新增站点后需重新 `pnpm build:burn` 并 `cargo build`。
