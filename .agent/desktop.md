# Tauri 壳

> 什么时候读：改窗口、托盘、command、capabilities、CSP、打包配置时。

## 定位

`apps/desktop` 只负责系统能力和启动内嵌服务，**不承载业务**。

允许放：

- 窗口 / 托盘 / 菜单 / 快捷键
- 文件选择、目录打开、系统通知
- 自动更新、单实例、深链接
- 启动和关闭内嵌服务

不允许放：

- 数据库查询、业务计算、文件解析
- 任何「前端 invoke 一下就完成业务」的 command
- 与 `apps/server` 重复的逻辑

## 新增壳能力 command

1. 在 `apps/desktop/src/lib.rs` 写 `#[tauri::command]`。
2. 加进 `tauri::generate_handler![...]`。
3. 如果用到新插件：改 `Cargo.toml`、在 `Builder` 上 `.plugin(...)`、在 `capabilities/default.json` 加权限。
4. 前端用 `invoke("command_name")`，并且仅限壳能力。

> 业务数据一律走 HTTP；不要把 `get_server_url` 之外的服务端信息塞进 command。

## 配置注意

- `productName` / `identifier` 影响安装、升级和用户数据目录，非明确要求不要改。当前是 `HDM Assets` / `com.hdm.assets`。
- `beforeDevCommand` / `beforeBuildCommand` 已经负责构建 `apps/web`，不要在别处重复构建。
- 桌面端 `App.tsx` 用 `HashRouter`，浏览器用 `BrowserRouter`。不要统一改成 `BrowserRouter`：Tauri 自定义协议不保证未知路径回退到 `index.html`。
- `security.csp` 只放行了本机服务；以后接远程服务端时，记得把域名加进 `connect-src`。开发环境用 `devCsp` 单独放宽。
- `apps/desktop/gen/` 是 Tauri 生成目录，不要手改。
- Tauri CLI 用 pnpm 安装的本地版本；`cargo tauri` 走全局版本，可能和 `package.json` 里的版本不一致。

## 打包

```bash
pnpm pack        # 当前平台全部格式
pnpm pack:win    # NSIS
pnpm pack:msi    # MSI
```

产物在 `target/release/bundle/` 下。
