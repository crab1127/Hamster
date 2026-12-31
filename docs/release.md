# 推送与发布

公开分发以 GitHub 为准。Gitee 只同步源码，不出安装包。

| 用途 | 远程名 | 地址 |
|---|---|---|
| GitHub 主仓、CI、Release、安装包 | `github` | <https://github.com/crab1127/Hamster> |
| Gitee 源码镜像 | `origin` | <https://gitee.com/haoduomi/hdm-assets> |

当前 `master` 跟踪 `github/master`。只执行 `git push` 只会推到 GitHub。

查看远程：

```bash
git remote -v
```

## 1. 推送日常代码

提交之后，两边都推：

```bash
git push github master
git push origin master
```

推到 GitHub 的 `master` 或 `main` 会跑 `.github/workflows/ci.yml`。发版本前先确认这次 CI 通过。

## 2. 发一个新版本

安装包文件名跟应用版本走，Release 名称跟 Git 标签走。两边必须是同一个号。

1. 把版本号改成同一个新号，例如 `0.1.1`：
   - `apps/desktop/tauri.conf.json` 的 `version`
   - `Cargo.toml` 的 workspace `version`
   - `apps/desktop/Cargo.toml` 的 `version`
2. 提交，并按上一节推到 GitHub 和 Gitee。
3. 等 GitHub 上的 CI 通过。
4. 打标签并推送。标签必须是 `v` 加版本号：

```bash
git tag v0.1.1
git push github v0.1.1
git push origin v0.1.1
```

只有推到 GitHub 的 `v*` 标签会触发 `.github/workflows/release.yml`。Gitee 上的同名标签只同步源码。

## 3. 标签推送后会发生什么

GitHub Actions 会自动构建，并创建一份 **草稿** Release，标题为「仓鼠」加标签名，例如「仓鼠 v0.1.1」。构建成功不会自动公开。

草稿里应有这些附件：

| 产物 | 文件 |
|---|---|
| Windows 桌面 | `Hamster_<版本>_x64-setup.exe`、`Hamster_<版本>_x64_en-US.msi` |
| macOS 桌面 | `Hamster_<版本>_aarch64.dmg`、`Hamster_<版本>_x64.dmg`，以及对应的 `.app.tar.gz` |
| Linux 桌面 | `Hamster_<版本>_amd64.AppImage`、`.deb`、`.rpm` |
| 独立服务端 | `hamster-server-windows-x64.zip`、`hamster-server-macos.zip`、`hamster-server-linux-x64.zip` |
| 浏览器扩展 | `hamster-browser-extension.zip` |

同时推送 Docker 镜像 `ghcr.io/crab1127/hamster:<版本>`，并更新 `latest`。

到 [Releases](https://github.com/crab1127/Hamster/releases) 核对附件齐全后，再手动发布。发布后的下载地址是：

`https://github.com/crab1127/Hamster/releases/tag/v0.1.1`

当前 Windows / macOS 安装包没有代码签名。Windows 可能出现 SmartScreen 提示，macOS 可能提示无法验证开发者。

## 4. 构建失败时

不要重复推已经存在的标签。

1. 看 GitHub 上这次 Release 工作流的失败日志。
2. 修好后提交，并重新推到 GitHub 和 Gitee。
3. 删掉这次失败留下的草稿。
4. 删除旧标签，再把同一个版本号打到新提交上：

```bash
git tag -d v0.1.1
git push github :refs/tags/v0.1.1
git push origin :refs/tags/v0.1.1
git tag v0.1.1
git push github v0.1.1
git push origin v0.1.1
```

已经公开发布的版本不要这样挪标签。需要重发时，升一个新版本号。

## 5. 当前构建约束

发布流水线和 CI 固定使用 Rust 1.99.1。项目锁定的 `ort 2.0.0-rc.10` 在 Rust 1.100 及以后的构建目录结构下，Windows 打包会失败。升级 Rust 之前，先升级 `ort`。

工作流以仓库里的文件为准：

- 日常检查：`.github/workflows/ci.yml`
- 打标签后的构建：`.github/workflows/release.yml`
