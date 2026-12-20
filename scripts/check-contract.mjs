/**
 * 契约字段守卫：比对 api-contract 的 Rust DTO 与 web/types.ts 的 TS interface。
 *
 * 后端 DTO 是唯一事实源；只校验「两边都出现」的同名类型，Rust 字段必须能在
 * 对应 TS interface 中找到（考虑 #[serde(rename = "...")]）。TS 侧多出的字段
 * 视为前端计算字段，仅提示不失败。新增/删除 DTO 字段忘了同步前端时此处飘红。
 *
 * 用法：node scripts/check-contract.mjs   （仓库根目录执行）
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRustStructs, parseTsInterfaces } from "./lib/ts-object-parser.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_DIR = join(ROOT, "crates/api-contract/src");
const TYPES_FILE = join(ROOT, "apps/web/src/api/types.ts");

const rustFiles = readdirSync(CONTRACT_DIR)
  .filter((f) => f.endsWith(".rs"))
  .map((f) => ({ name: f, text: readFileSync(join(CONTRACT_DIR, f), "utf8") }));
const rust = parseRustStructs(rustFiles);
const tsInterfaces = parseTsInterfaces(readFileSync(TYPES_FILE, "utf8"));

const errors = [];
const notes = [];
let compared = 0;

for (const [name, rustFields] of rust) {
  const tsFields = tsInterfaces.get(name);
  if (!tsFields) continue; // 前端没有对应 interface（内部 DTO），跳过
  compared += 1;
  const missing = [...rustFields].filter((f) => !tsFields.has(f));
  const extra = [...tsFields].filter((f) => !rustFields.has(f));
  if (missing.length) {
    errors.push(`${name}: 前端缺字段 ${missing.join(", ")}（Rust 有，types.ts 无）`);
  }
  if (extra.length) {
    notes.push(`${name}: 前端额外字段 ${extra.join(", ")}`);
  }
}

console.log(`[contract] 比对 ${compared} 组同名 DTO / interface`);
if (notes.length) {
  console.log(`[contract] 提示 ${notes.length} 处前端额外字段：`);
  for (const note of notes) console.log(`  · ${note}`);
}
if (errors.length) {
  console.error(`[contract] 发现 ${errors.length} 处契约漂移：`);
  for (const err of errors) console.error(`  ✗ ${err}`);
  process.exit(1);
}
console.log("[contract] ✓ 契约字段一致");
