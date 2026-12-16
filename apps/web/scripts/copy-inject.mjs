import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "dist-inject", "sniff-overlay.js");
const destDir = path.join(root, "..", "desktop", "generated");
const dest = path.join(destDir, "sniff-overlay.js");

/** 把 dist-inject/sniff-overlay.js 同步到 desktop/generated（Rust 读取 / include_str）。 */
export function copyInject() {
  mkdirSync(destDir, { recursive: true });
  copyFileSync(src, dest);
  console.log(`[inject] copied → ${dest}`);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  copyInject();
}
