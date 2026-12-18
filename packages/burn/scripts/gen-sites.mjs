/**
 * 扫描 src/<category>/*.ts，发现所有站点脚本。
 *
 * 目录约定（新增分类只需在 CATEGORIES 里加一行）：
 *   src/video/   视频站点脚本
 *   src/comic/   漫画站点脚本
 *   src/music/   音乐站点脚本
 *
 * 站点脚本约定：
 *   - 文件名即站点 key（小写），如 bilibili.ts -> key "bilibili"
 *   - 需导出一个继承 Burn 的类（具名导出即可，导出名不限）
 *   - *.test.ts、以下划线开头的文件、index.ts 会被忽略
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, "..")
const srcDir = path.join(pkgRoot, "src")

/** 站点分类目录。以后加 novel/movie 等分类，在这里加目录名即可。 */
export const CATEGORIES = ["video", "comic", "music"]

/** 扫描所有分类目录，返回 [{ category, key, file(绝对路径) }]。 */
export function discoverSites() {
  const sites = []
  const seen = new Set()
  for (const category of CATEGORIES) {
    const dir = path.join(srcDir, category)
    if (!fs.existsSync(dir)) continue
    const files = fs
      .readdirSync(dir)
      .filter(
        (f) =>
          f.endsWith(".ts") &&
          !f.endsWith(".test.ts") &&
          !f.startsWith("_") &&
          f !== "index.ts",
      )
      .sort()
    for (const file of files) {
      const stem = file.slice(0, -3)
      const key = stem.toLowerCase()
      if (seen.has(key)) {
        throw new Error(`[burn:sites] duplicate site key "${key}" (${category}/${file})`)
      }
      seen.add(key)
      sites.push({ category, key, file: path.join(dir, file) })
    }
  }
  return sites
}

/** 发现站点并打印摘要；返回站点数组。 */
export function generate() {
  const sites = discoverSites()
  const summary = sites.length
    ? sites.map((s) => `${s.category}/${s.key}`).join(", ")
    : "(no sites)"
  console.log(`[burn:sites] ${sites.length} site(s): ${summary}`)
  return sites
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generate()
}
