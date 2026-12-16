//! 前端资源进二进制靠 rust-embed；仅改 `web/` 时 .rs 不变，Cargo 会跳过重编。
//! 这里声明依赖，保证 `pnpm pack:server` 同步 dist 后一定会重新嵌入。

fn main() {
    println!("cargo:rerun-if-changed=web");
    println!("cargo:rerun-if-changed=.web-embed-stamp");
}
