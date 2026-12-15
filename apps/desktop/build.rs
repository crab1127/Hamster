//! 确保 `bundle.externalBin` 指向的 sidecar 在 tauri-build 校验前存在。
//! 正式打包请先跑仓库根目录 `pnpm prepare:bundle`（会写入真正的 release 产物）。

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    ensure_mcp_sidecar();
    ensure_extension_resource_dir();
    tauri_build::build();
}

fn ensure_mcp_sidecar() {
    let triple = env::var("TAURI_ENV_TARGET_TRIPLE")
        .or_else(|_| env::var("TARGET"))
        .unwrap_or_else(|_| host_triple_fallback());

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let binaries = manifest_dir.join("binaries");
    let _ = fs::create_dir_all(&binaries);

    let exe = if env::var("CARGO_CFG_TARGET_OS").ok().as_deref() == Some("windows")
        || cfg!(windows)
    {
        format!("hdm-mcp-{triple}.exe")
    } else {
        format!("hdm-mcp-{triple}")
    };
    let dest = binaries.join(&exe);

    println!("cargo:rerun-if-changed={}", dest.display());
    println!("cargo:rerun-if-changed={}", manifest_dir.join("binaries").display());

    if dest.is_file() && dest.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        return;
    }

    // 优先复用已编译的 workspace 产物。
    let workspace_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| manifest_dir.clone());
    for profile in ["release", "debug"] {
        let name = if cfg!(windows) {
            "hdm-mcp.exe"
        } else {
            "hdm-mcp"
        };
        let candidate = workspace_root.join("target").join(profile).join(name);
        if candidate.is_file() {
            let _ = fs::copy(&candidate, &dest);
            if dest.is_file() {
                return;
            }
        }
    }

    // 仍没有：写一个占位文件，让 `cargo check` / `tauri dev` 不因 externalBin 校验失败。
    // 安装包务必先 `pnpm prepare:bundle`。
    let _ = fs::write(&dest, b"");
    println!(
        "cargo:warning=hdm-mcp sidecar missing; wrote empty placeholder at {}. Run `pnpm prepare:bundle` before packing.",
        dest.display()
    );
}

fn ensure_extension_resource_dir() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let dir = manifest_dir.join("resources").join("browser-extension");
    let _ = fs::create_dir_all(&dir);
    let keep = dir.join(".gitkeep");
    if !keep.exists() {
        let _ = fs::write(&keep, b"");
    }
    println!("cargo:rerun-if-changed={}", dir.display());
}

fn host_triple_fallback() -> String {
    let output = Command::new("rustc")
        .args(["--print", "host-tuple"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    output.unwrap_or_else(|| "x86_64-pc-windows-msvc".into())
}
