/**
 * 把 packages/burn 转成供 Rust QuickJS 使用的纯 JS，平铺输出到 crates/burn/script/。
 *
 * 产物（全部平铺在 script/ 根目录，无子目录）：
 *   runtime.js   核心：bundle 出的 Burn 基类 + 依赖 + quickjs-host（单桥宿主），
 *                安装全局 Burn / __BURN_DEFAULT_HOST__ / __BURN_CREATE__ / __BURN_CALL__。
 *   <key>.js     每个站点一个脚本：esbuild.transform 只去类型，
 *                去掉 import/export 后得到纯 `class Brun extends Burn {...}`，语义可读。
 *
 * 站点模板约定：源码 `export class Xxx extends Burn`，import 仅来自 ../burn。
 * Rust 加载时把 `class Brun` 替换为唯一类名，再经 __BURN_CREATE__ 实例化。
 *
 * 用法：pnpm --filter @hdm/burn build:quickjs  或  pnpm build:burn
 */
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { generate, CATEGORIES } from "./gen-sites.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, "..")
const repoRoot = path.resolve(pkgRoot, "../..")
const scriptDir = path.join(repoRoot, "crates/burn/script")

/** pnpm 把 esbuild 放在 .pnpm 虚拟 store 里，常规 require 解析不到，这里手动定位。 */
function loadEsbuild() {
  const tries = []
  try {
    tries.push(createRequire(path.join(repoRoot, "package.json")).resolve("esbuild"))
  } catch {
    // ignore
  }
  const pnpmDir = path.join(repoRoot, "node_modules/.pnpm")
  if (fs.existsSync(pnpmDir)) {
    for (const name of fs.readdirSync(pnpmDir)) {
      if (name.startsWith("esbuild@")) {
        tries.push(path.join(pnpmDir, name, "node_modules/esbuild"))
      }
    }
  }
  for (const entry of tries) {
    try {
      const req = createRequire(path.join(entry, "package.json"))
      return req("esbuild")
    } catch {
      // ignore
    }
  }
  throw new Error("esbuild not found; run pnpm install first")
}

const esbuild = loadEsbuild()
const { build, transform } = esbuild

const TARGET = "es2023" // rquickjs 0.15 内置 quickjs-ng，支持到 ES2023

/** 去掉 import/export，得到可被 QuickJS 直接 eval 的纯类声明。 */
function postProcess(code) {
  let out = code
  out = out.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*\n?/gm, "")
  out = out.replace(/^import\s+['"][^'"]+['"];?\s*\n?/gm, "")
  out = out.replace(/^export\s+class\s+\w+/m, "class Brun")
  return `${out.trim()}\n`
}

/** 校验产物：无残留 import/export、必须是 class Brun extends Burn、无 Node 依赖。 */
function validate(code) {
  const issues = []
  if (/^import\s/m.test(code)) issues.push("残留 import")
  if (/^export\s/m.test(code)) issues.push("残留 export")
  if (!/^class\s+Brun\s+extends\s+Burn\b/m.test(code)) {
    issues.push("缺少 class Brun extends Burn")
  }
  // 去掉注释后再查 Node 依赖，避免注释里提到 axios 之类的字样误报。
  const noComments = code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
  if (/\b(axios|cheerio|puppeteer|jsdom|require\()\b/.test(noComments)) {
    issues.push("含 Node 专属依赖")
  }
  return issues
}

// 清空旧产物（分类子目录 + 旧 js），全部改为平铺。
for (const cat of CATEGORIES) {
  fs.rmSync(path.join(scriptDir, cat), { recursive: true, force: true })
}
for (const f of fs.readdirSync(scriptDir)) {
  if (f.endsWith(".js")) fs.rmSync(path.join(scriptDir, f), { force: true })
}

// 1) 扫描站点（不生成任何清单文件，站点脚本头部自带分类元数据）。
const sites = generate()

// 2) 打包核心 runtime.js（bundle：含 Burn 基类、依赖与 quickjs-host 单桥宿主）。
//    入口用 esbuild stdin 内联生成，不落盘单独文件。
const coreEntry = [
  'import { installQuickjsRuntime } from "./quickjs-host"',
  "installQuickjsRuntime()",
].join("\n")
const runtimeOut = path.join(scriptDir, "runtime.js")
await build({
  stdin: {
    contents: coreEntry,
    resolveDir: path.join(pkgRoot, "src"),
    sourcefile: "quickjs-core-entry.ts",
    loader: "ts",
  },
  outfile: runtimeOut,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: TARGET,
  minify: false,
  charset: "utf8",
  legalComments: "none",
  alias: { "puppeteer-core": path.join(here, "puppeteer-stub.mjs") },
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
})
console.log(`[burn] wrote ${runtimeOut}`)

// 3) 每个站点：transform 只去类型 → 后处理 → 校验 → 平铺写出。
let skipped = 0
for (const site of sites) {
  const source = fs.readFileSync(site.file, "utf8")
  const { code } = await transform(source, {
    loader: "ts",
    target: TARGET,
    tsconfigRaw: {
      compilerOptions: {
        target: TARGET,
        module: "esnext",
        useDefineForClassFields: false,
      },
    },
  })
  const processed = postProcess(code)
  const issues = validate(processed)
  if (issues.length) {
    console.warn(`[skip] ${site.key}: ${issues.join(", ")}`)
    skipped++
    continue
  }
  // 头部注释携带分类元数据，Rust 运行时扫描 script/ 目录时据此归类（不额外生成清单文件）。
  const withMeta = `// @burn-site ${site.category}/${site.key}\n${processed}`
  const outfile = path.join(scriptDir, `${site.key}.js`)
  fs.writeFileSync(outfile, withMeta, "utf8")
  console.log(`[burn] wrote ${outfile}`)
}

console.log(`\n[burn] 完成: ${sites.length - skipped} 成功, ${skipped} 跳过`)
if (skipped) process.exitCode = 1
