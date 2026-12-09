import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "dist-inject", "sniff-overlay.js");
const destDir = path.join(root, "..", "desktop", "generated");
const dest = path.join(destDir, "sniff-overlay.js");

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);
console.log(`[inject] copied → ${dest}`);
