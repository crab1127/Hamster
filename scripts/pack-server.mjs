/**
 * 独立 server 发行包：先构建前端，拷进 apps/server/web（rust-embed），再 release 编译。
 *
 * 产物：dist/server/<os>-<arch>/server[.exe]
 *
 * 用法：node scripts/pack-server.mjs
 * 根目录：pnpm pack:server
 */

import { execSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDist = path.join(root, "apps", "web", "dist");
const serverWeb = path.join(root, "apps", "server", "web");
const placeholderPath = path.join(serverWeb, "index.html");
const isWin = process.platform === "win32";
const exeSuffix = isWin ? ".exe" : "";

const PLACEHOLDER_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>HDM Server</title>
    <style>
      body {
        font-family: system-ui, sans-serif;
        max-width: 36rem;
        margin: 4rem auto;
        padding: 0 1rem;
        line-height: 1.5;
        color: #1a1a1a;
      }
      code {
        font-size: 0.9em;
        background: #f3f3f3;
        padding: 0.1em 0.35em;
        border-radius: 4px;
      }
    </style>
  </head>
  <body>
    <h1>HDM Server</h1>
    <p>
      这是编译占位页。完整网页版请先构建前端再编服务端：
    </p>
    <p><code>pnpm pack:server</code></p>
    <p>或开发时：</p>
    <p><code>pnpm --filter web build</code> → 拷入 <code>apps/server/web</code> → <code>cargo build -p server</code></p>
  </body>
</html>
`;

function run(command) {
  console.log(`\n> ${command}`);
  execSync(command, { cwd: root, stdio: "inherit", shell: true });
}

function emptyDir(dir) {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(dir, { recursive: true });
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

/** Windows 上若 server.exe 仍在运行，直接覆盖会 EPERM。 */
function copyBuiltBinary(built, dest) {
  try {
    copyFileSync(built, dest);
    return;
  } catch (error) {
    if (error && (error.code === "EPERM" || error.code === "EBUSY")) {
      const tmp = `${dest}.new`;
      try {
        copyFileSync(built, tmp);
      } catch (inner) {
        throw new Error(
          `无法写入 ${dest}（文件被占用，code=${error.code}）。\n` +
            `请先结束正在运行的 server.exe 后再打包：\n` +
            `  taskkill /IM server.exe /F\n` +
            `原始错误: ${inner}`,
        );
      }
      throw new Error(
        `已生成 ${path.basename(tmp)}，但无法覆盖正在运行的 ${path.basename(dest)}。\n` +
          `请先结束 server.exe，再把 ${path.basename(tmp)} 改名为 ${path.basename(dest)}，或重新执行 pnpm pack:server。`,
      );
    }
    throw error;
  }
}

function hostLabel() {
  const platform =
    process.platform === "win32"
      ? "windows"
      : process.platform === "darwin"
        ? "macos"
        : "linux";
  const arch = process.arch === "x64" ? "x64" : process.arch;
  return `${platform}-${arch}`;
}

function restorePlaceholder() {
  emptyDir(serverWeb);
  writeFileSync(placeholderPath, PLACEHOLDER_HTML, "utf8");
}

console.log("pack-server: build web");
run("pnpm --filter web build");

if (!existsSync(webDist) || readdirSync(webDist).length === 0) {
  throw new Error(`web dist 为空: ${webDist}`);
}

console.log("pack-server: sync web → apps/server/web");
emptyDir(serverWeb);
cpSync(webDist, serverWeb, { recursive: true });

const webEntries = readdirSync(serverWeb);
if (!webEntries.includes("index.html")) {
  throw new Error("apps/server/web 缺少 index.html，前端同步失败");
}
console.log(`pack-server: embedded web entries (top-level): ${webEntries.length}`);

// 戳一下指纹文件，避免 Cargo 因「.rs 未变」跳过重编，导致仍嵌入占位页。
const stampPath = path.join(root, "apps", "server", ".web-embed-stamp");
writeFileSync(stampPath, `${Date.now()}\n${webEntries.sort().join("\n")}\n`, "utf8");

try {
  console.log("pack-server: cargo build -p server --release");
  run("cargo build -p server --release");
} finally {
  // 避免把整包前端写进 git；二进制里已经嵌入了构建时的内容。
  restorePlaceholder();
  console.log("pack-server: restored apps/server/web placeholder");
}

const built = path.join(root, "target", "release", `server${exeSuffix}`);
if (!existsSync(built)) {
  throw new Error(`未找到编译产物: ${built}`);
}

const outDir = path.join(root, "dist", "server", hostLabel());
// 不要整目录 rm：Windows 上正在运行的 server.exe 会让 emptyDir EPERM；
// 而且会误删用户放在同目录的 .env。
ensureDir(outDir);
const dest = path.join(outDir, `server${exeSuffix}`);
copyBuiltBinary(built, dest);

const envExample = `# 放在 server 可执行文件同级，文件名必须是 .env
# 已在系统/终端里设置的变量优先生效，不会被本文件覆盖。

# HDM_SERVER_HOST=127.0.0.1
HDM_SERVER_PORT=18321
# HDM_AUTH_TOKEN=change-me
# HDM_SERVER_CORS_ORIGIN=*

# MEDIAFORGE_APP_DIR=
# MEDIAFORGE_DATA_DIR=
# MEDIAFORGE_DB_PATH=
# MEDIAFORGE_FFMPEG=
# MEDIAFORGE_WEB_DIR=
`;
writeFileSync(path.join(outDir, ".env.example"), envExample, "utf8");

writeFileSync(
  path.join(outDir, "README.txt"),
  `HDM Assets — standalone server

Start:
  ./${path.basename(dest)}

Config:
  Copy .env.example to .env (same folder as the binary) and edit.
  The server loads that file on startup.

Open in browser:
  http://127.0.0.1:18321   (or the port in .env)

Common env (also valid in .env):
  HDM_SERVER_HOST=0.0.0.0
  HDM_SERVER_PORT=18321
  HDM_AUTH_TOKEN=your-secret
  MEDIAFORGE_APP_DIR=/path/to/data
  MEDIAFORGE_DATA_DIR=/path/to/data
  MEDIAFORGE_WEB_DIR=/path/to/web
  MEDIAFORGE_FFMPEG=/path/to/ffmpeg

Docker / NAS: see docs/deploy.md
`,
  "utf8",
);

console.log(`\npack-server: done → ${path.relative(root, dest)}`);
