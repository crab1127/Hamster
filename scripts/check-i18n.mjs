/**
 * i18n 防腐化校验（对应 docs/i18n-risk-checklist.md §4）。
 *
 * 1. 语义命名空间 zh/en 的 key 集合完全一致（app / settings / common / panel / ext）；
 * 2. en 叶子值非空、不含中文字符，且与 zh 对照的占位符集合一致；
 * 3. auto 词典（中文原文 → 英文）每条：en 值非空、不含中文，key/value 占位符集合一致；
 * 4. 扩展 manifest 的 __MSG_*__ 在两份 _locales 都有定义、两文件 key 一致、default_locale 存在。
 *
 * 用法：node scripts/check-i18n.mjs   （仓库根目录执行）
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseObjectLiteral } from "./lib/ts-object-parser.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const p = (rel) => resolve(ROOT, rel);
const CJK = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const PH = /\{\{\s*(\w+)\s*\}\}/g;

const errors = [];
const err = (msg) => errors.push(msg);

function placeholderSet(s) {
  const set = new Set();
  const re = new RegExp(PH.source, "g");
  let m;
  while ((m = re.exec(s))) set.add(m[1]);
  return set;
}
function samePlaceholders(a, b) {
  const sa = [...placeholderSet(a)].sort().join(",");
  const sb = [...placeholderSet(b)].sort().join(",");
  return sa === sb;
}
const parseResource = (rel) => parseObjectLiteral(readFileSync(p(rel), "utf8"));

// ---------- 1&2. 语义命名空间 zh/en 对照 ----------
const semanticPairs = [
  ["common", "packages/i18n/src/locales/zh-CN/common.ts", "packages/i18n/src/locales/en-US/common.ts"],
  ["app", "apps/web/src/i18n/locales/zh-CN/app.ts", "apps/web/src/i18n/locales/en-US/app.ts"],
  ["settings", "apps/web/src/i18n/locales/zh-CN/settings.ts", "apps/web/src/i18n/locales/en-US/settings.ts"],
  ["panel", "apps/browser-extension/src/i18n/locales/zh-CN/panel.ts", "apps/browser-extension/src/i18n/locales/en-US/panel.ts"],
  ["ext", "apps/browser-extension/src/i18n/locales/zh-CN/ext.ts", "apps/browser-extension/src/i18n/locales/en-US/ext.ts"],
];

for (const [ns, zhFile, enFile] of semanticPairs) {
  const zh = parseResource(zhFile);
  const en = parseResource(enFile);
  const zhKeys = new Set(zh.keys());
  const enKeys = new Set(en.keys());
  for (const key of zhKeys) if (!enKeys.has(key)) err(`[${ns}] 英文缺 key: ${key}`);
  for (const key of enKeys) if (!zhKeys.has(key)) err(`[${ns}] 英文多出 key（中文无）: ${key}`);
  for (const [key, value] of en) {
    if (value.trim() === "") err(`[${ns}] 英文值为空: ${key}`);
    if (CJK.test(value)) err(`[${ns}] 英文值含中文: ${key} = "${value}"`);
    const zhValue = zh.get(key);
    if (zhValue !== undefined && !samePlaceholders(zhValue, value)) {
      err(`[${ns}] 占位符不一致: ${key}（zh="${zhValue}" / en="${value}"）`);
    }
  }
  console.log(`[i18n] 命名空间 ${ns}: zh=${zh.size} en=${en.size}`);
}

// ---------- 3. auto 词典 ----------
const autoMap = new Map();
for (let i = 1; i <= 5; i += 1) {
  const part = parseResource(`apps/web/src/i18n/locales/en-US/auto-${i}.ts`);
  for (const [key, value] of part) autoMap.set(key, value);
}
for (const [key, value] of autoMap) {
  if (value.trim() === "") err(`[auto] 英文值为空: ${key}`);
  if (CJK.test(value)) err(`[auto] 英文值含中文: ${key} = "${value}"`);
  if (!samePlaceholders(key, value)) err(`[auto] 占位符不一致: key="${key}" / value="${value}"`);
}
console.log(`[i18n] auto 词典: ${autoMap.size} 条`);

// ---------- 4. 扩展 manifest / _locales ----------
const manifestText = readFileSync(p("apps/browser-extension/manifest.config.ts"), "utf8");
if (!/default_locale\s*:/.test(manifestText)) err("[manifest] 缺少 default_locale");
const referenced = new Set();
const reMsg = /__MSG_(\w+)__/g;
let m;
while ((m = reMsg.exec(manifestText))) referenced.add(m[1]);

const zhMessages = JSON.parse(readFileSync(p("apps/browser-extension/public/_locales/zh_CN/messages.json"), "utf8"));
const enMessages = JSON.parse(readFileSync(p("apps/browser-extension/public/_locales/en/messages.json"), "utf8"));
const zhMsgKeys = new Set(Object.keys(zhMessages));
const enMsgKeys = new Set(Object.keys(enMessages));
for (const key of referenced) {
  if (!zhMsgKeys.has(key)) err(`[_locales] zh_CN 缺 __MSG_${key}__`);
  if (!enMsgKeys.has(key)) err(`[_locales] en 缺 __MSG_${key}__`);
}
for (const key of zhMsgKeys) if (!enMsgKeys.has(key)) err(`[_locales] en 缺 key: ${key}`);
for (const key of enMsgKeys) if (!zhMsgKeys.has(key)) err(`[_locales] zh_CN 缺 key: ${key}`);
console.log(`[i18n] 扩展 manifest 消息引用: ${referenced.size} 条，_locales zh=${zhMsgKeys.size} en=${enMsgKeys.size}`);

// ---------- 结果 ----------
if (errors.length) {
  console.error(`\n[i18n] 发现 ${errors.length} 处问题：`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log("[i18n] ✓ 中英 key / 占位符 / 值 / manifest 一致");
