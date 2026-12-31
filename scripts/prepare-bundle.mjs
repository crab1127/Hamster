/**
 * 打包前准备：编译 hdm-mcp，构建浏览器扩展，拷进 apps/desktop 供 Tauri bundle。
 *
 * - binaries/hdm-mcp-$TARGET_TRIPLE[.exe]  → bundle.externalBin
 * - resources/browser-extension/**         → bundle.resources → $RESOURCE/browser-extension/
 *
 * 用法：node scripts/prepare-bundle.mjs [--target <triple>]
 * 由根目录 `pnpm pack*` 在 `cargo tauri build` 之前调用。
 * 交叉编译时传入与 `tauri build --target` 相同的 triple，或设置 CARGO_BUILD_TARGET。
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

function argTarget() {
  const index = process.argv.indexOf("--target");
  if (index >= 0 && process.argv[index + 1]) {
    return process.argv[index + 1].trim();
  }
  return "";
}

function envTarget() {
  // GitHub matrix 在本机目标上会把 CARGO_BUILD_TARGET 设成空串。
  // 空串不能交给 cargo，否则报 target was empty。
  return (process.env.CARGO_BUILD_TARGET || process.env.TARGET || "").trim();
}

function targetTriple() {
  return envTarget() || argTarget() || hostTriple();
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
  const host = hostTriple();
  const triple = targetTriple();
  console.log(`host triple: ${host}`);
  console.log(`target triple: ${triple}`);

  const cross = triple !== host;
  run(
    cross
      ? `cargo build -p hdm-mcp --release --target ${triple}`
      : "cargo build -p hdm-mcp --release",
  );

  const fileName = `hdm-mcp${exeSuffix}`;
  // 设置了 CARGO_BUILD_TARGET 时，即使目标和本机相同，cargo 也会写到 target/<triple>/release。
  const candidates = cross
    ? [path.join(root, "target", triple, "release", fileName)]
    : [
        path.join(root, "target", "release", fileName),
        path.join(root, "target", triple, "release", fileName),
      ];
  const built = candidates.find((candidate) => existsSync(candidate));
  if (!built) {
    throw new Error(`未找到编译产物: ${candidates.join(" 或 ")}`);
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
