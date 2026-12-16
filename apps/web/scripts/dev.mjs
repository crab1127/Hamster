/**
 * 桌面开发：Vite + browser-inject watch 并行。
 * 先由 package.json 跑完一次 build:inject，再启动本脚本。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const children = [];
let exiting = false;

function run(args) {
  const child = spawn("pnpm", ["exec", ...args], {
    cwd: root,
    stdio: "inherit",
    shell: true,
    env: process.env,
  });
  children.push(child);
  child.on("exit", (code, signal) => {
    if (exiting) return;
    exiting = true;
    for (const c of children) {
      if (c !== child && !c.killed) c.kill(signal ?? "SIGTERM");
    }
    process.exit(code ?? (signal ? 1 : 0));
  });
}

function shutdown() {
  if (exiting) return;
  exiting = true;
  for (const c of children) {
    if (!c.killed) c.kill("SIGTERM");
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

run(["vite", "build", "--watch", "--config", "vite.inject.config.ts"]);
run(["vite"]);
