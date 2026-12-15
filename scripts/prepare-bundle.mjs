/**
 * 打包前准备：编译 hdm-mcp，构建浏览器扩展，拷进 apps/desktop 供 Tauri bundle。
 *
 * - binaries/hdm-mcp-$TARGET_TRIPLE[.exe]  → bundle.externalBin
 * - resources/browser-extension/**         → bundle.resources → $RESOURCE/browser-extension/
 *
 * 用法：node scripts/prepare-bundle.mjs
 * 由根目录 `pnpm pack*` 在 `cargo tauri build` 之前调用。
 */

import { execSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = path.join(root, "apps", "desktop");
const binariesDir = path.join(desktopDir, "binaries");
const extensionOut = path.join(desktopDir, "resources", "browser-extension");
const extensionSrc = path.join(root, "apps", "browser-extension", "dist");
const isWin = process.platform === "win32";
const exeSuffix = isWin ? ".exe" : "";

function run(command, opts = {}) {
  console.log(`\n> ${command}`);
  execSync(command, {
    cwd: root,
    stdio: "inherit",
    shell: true,
    ...opts,
  });
}

function hostTriple() {
  try {
    return execSync("rustc --print host-tuple", { encoding: "utf8" }).trim();
  } catch {
    const verbose = execSync("rustc -Vv", { encoding: "utf8" });
    const match = verbose.match(/host:\s+(\S+)/);
    if (!match) {
      throw new Error("无法解析 rustc host triple");
    }
    return match[1];
  }
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function emptyDir(dir) {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
  ensureDir(dir);
}

function prepareMcp() {
  const triple = hostTriple();
  console.log(`host triple: ${triple}`);

  run("cargo build -p hdm-mcp --release");

  const built = path.join(root, "target", "release", `hdm-mcp${exeSuffix}`);
  if (!existsSync(built)) {
    throw new Error(`未找到编译产物: ${built}`);
  }

  emptyDir(binariesDir);
  // 占位，避免空目录被忽略；真正给 Tauri 的是带 triple 的名字。
  const dest = path.join(binariesDir, `hdm-mcp-${triple}${exeSuffix}`);
  copyFileSync(built, dest);
  console.log(`mcp → ${path.relative(root, dest)}`);
}

function prepareExtension() {
  run("pnpm --filter browser-extension build");

  if (!existsSync(extensionSrc)) {
    throw new Error(`扩展构建产物不存在: ${extensionSrc}`);
  }
  const entries = readdirSync(extensionSrc);
  if (entries.length === 0) {
    throw new Error(`扩展 dist 为空: ${extensionSrc}`);
  }

  emptyDir(extensionOut);
  cpSync(extensionSrc, extensionOut, { recursive: true });
  console.log(
    `extension → ${path.relative(root, extensionOut)} (${entries.length} top-level entries)`,
  );
}

prepareMcp();
prepareExtension();
console.log("\nprepare-bundle: done");
