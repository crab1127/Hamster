/**
 * 从 public/file-icon 图标包生成前端映射表。
 *
 * 用法：node apps/web/scripts/gen-file-icon-map.mjs
 *
 * 为什么生成而不是运行时 fetch aliases.json：
 * - public/ 下的文件不能被 Vite import，运行时 fetch 会让图标首帧闪一下通用图标；
 * - alias 里大部分是电池/文件夹等无关项，打进 bundle 前先按 mimetypes/ 过滤；
 * - 图标名与扩展名由这份脚本单点维护，换图标包重跑一次即可。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const iconRoot = path.resolve(here, "../public/file-icon");
const output = path.resolve(here, "../src/lib/fileIconMap.generated.ts");

const aliases = JSON.parse(fs.readFileSync(path.join(iconRoot, "aliases.json"), "utf8"));
const shipped = fs
  .readdirSync(path.join(iconRoot, "mimetypes"))
  .filter((name) => name.endsWith(".svg"))
  .map((name) => name.slice(0, -4));
const shippedSet = new Set(shipped);

// aliases.json 是 target -> [别名]，取反成 alias -> shipped target；
// 只保留真正有图标的 target（文件夹/电池等别名对素材没意义，直接丢掉）。
const aliasMap = {};
for (const [target, names] of Object.entries(aliases)) {
  if (target.startsWith("$") || !Array.isArray(names) || !shippedSet.has(target)) continue;
  for (const name of names) {
    if (!shippedSet.has(name)) aliasMap[name] = target;
  }
}

/**
 * 扩展名 → 图标名。这一份是手工表：图标按 MIME 命名，而扩展名到 MIME 的关系
 * 不能靠字符串拼接推出来（`sql` 不是 `application-sql` 之外的唯一答案，
 * `wav` 在 freedesktop 里叫 `audio-vnd.wave`），所以显式列出。
 *
 * 覆盖三类：服务能力清单里的 42 种扩展名、default-allow 后常见的文本/代码/数据格式、
 * 以及默认过滤规则里仍可能被人手动放开的二进制格式。
 */
const extensionIcons = {
  // 图片
  avif: "image-avif", bmp: "image-bmp", gif: "image-gif", heic: "image-heif",
  heif: "image-heif", jpg: "image-jpeg", jpeg: "image-jpeg", png: "image-png",
  svg: "image-svg+xml", tif: "image-tiff", tiff: "image-tiff", webp: "image-webp",
  psd: "image-x-generic",
  // 视频
  mp4: "video-mp4", m4v: "video-mp4", mov: "video-quicktime", avi: "video-vnd.avi",
  webm: "video-webm", mkv: "video-x-matroska", flv: "video-x-generic",
  wmv: "video-x-generic", m2ts: "video-x-generic", mts: "video-x-generic", mpg: "video-x-generic",
  mpeg: "video-x-generic",
  // 音频
  mp3: "audio-mpeg", wav: "audio-vnd.wave", flac: "audio-flac",
  ogg: "audio-ogg", opus: "audio-ogg", m4a: "audio-mp4", aac: "audio-mp4",
  // 文档
  pdf: "application-pdf", doc: "application-msword",
  docx: "application-vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application-vnd.ms-excel",
  xlsx: "application-vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application-vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application-vnd.ms-powerpoint",
  pptx: "application-vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application-vnd.oasis.opendocument.text",
  ods: "application-vnd.oasis.opendocument.spreadsheet",
  odp: "application-vnd.oasis.opendocument.presentation",
  rtf: "application-rtf", epub: "application-epub+zip",
  csv: "text-csv", tsv: "text-tab-separated-values",
  md: "text-markdown", markdown: "text-markdown", txt: "text-plain",
  // 数据与配置
  sql: "application-sql", db: "application-vnd.sqlite3",
  sqlite: "application-vnd.sqlite3", sqlite3: "application-vnd.sqlite3",
  json: "application-json", jsonl: "application-json",
  toml: "application-toml", yaml: "application-yaml", yml: "application-yaml",
  xml: "application-xml", ipynb: "application-x-ipynb+json",
  log: "text-x-log", ini: "text-x-iniconf", conf: "text-x-iniconf",
  config: "text-x-iniconf", env: "text-x-dotenv",
  gitconfig: "text-x-gitconfig", gitignore: "text-x-gitconfig",
  lock: "text-x-lockfile", hcl: "text-x-hcl", tf: "text-x-hcl",
  proto: "text-x-protobuf", patch: "text-x-patch", diff: "text-x-patch",
  dockerfile: "text-x-dockerfile", makefile: "text-x-makefile", mk: "text-x-makefile",
  pem: "application-x-x509-ca-cert", crt: "application-x-x509-ca-cert",
  cer: "application-x-x509-ca-cert", key: "application-x-pem-key",
  pfx: "application-x-pkcs12", p12: "application-x-pkcs12",
  gpg: "application-pgp-encrypted", pgp: "application-pgp-encrypted",
  // 压缩包
  zip: "application-zip", rar: "application-vnd.rar",
  "7z": "application-x-7z-compressed", tar: "application-x-tar",
  gz: "application-gzip", bz2: "application-x-bzip2",
  xz: "application-x-xz", zst: "application-zstd",
  tgz: "application-x-compressed-tar", iso: "application-vnd.efi.iso",
  // 代码
  py: "text-x-python", js: "text-javascript", mjs: "text-javascript",
  cjs: "text-javascript", jsx: "text-javascript",
  ts: "text-x-typescript", tsx: "text-x-tsx",
  rs: "text-rust", go: "text-x-go", mod: "text-x-gomod", sum: "text-x-gosum",
  java: "text-x-java", kt: "text-x-kotlin", rb: "application-x-ruby",
  php: "application-x-php", pl: "application-x-perl",
  sh: "application-x-shellscript", ps1: "application-x-powershell",
  lua: "text-x-lua", swift: "text-x-swift",
  c: "text-x-csrc", h: "text-x-chdr",
  cc: "text-x-c++src", cpp: "text-x-c++src", cxx: "text-x-c++src",
  hpp: "text-x-c++hdr", hxx: "text-x-c++hdr", cs: "text-x-csharp",
  css: "text-css", scss: "text-x-scss", sass: "text-x-scss",
  html: "text-html", htm: "text-html", vim: "text-x-vim",
  // 字体
  ttf: "font-ttf", otf: "font-otf", woff: "font-woff", woff2: "font-woff2",
  // 可执行与安装包
  exe: "application-x-executable", dll: "application-x-executable",
  msi: "application-x-msi", apk: "application-vnd.android.package-archive",
  deb: "application-vnd.debian.binary-package", rpm: "application-x-rpm",
  appimage: "application-vnd.appimage", snap: "application-vnd.snap",
  jar: "application-java-archive", desktop: "application-x-desktop",
  // 其他
  ics: "text-calendar", cal: "text-calendar",
  vcf: "text-vcard", vcard: "text-vcard", eml: "message-rfc822",
};

// 手工表里写错的图标名会变成 404，生成时就拦下来。
for (const [extension, icon] of Object.entries(extensionIcons)) {
  if (!shippedSet.has(icon)) {
    throw new Error(`扩展名 ${extension} 指向不存在的图标 ${icon}`);
  }
}

function emitStringArray(values) {
  return values.map((value) => `  ${JSON.stringify(value)},`).join("\n");
}

function emitRecord(record) {
  return Object.entries(record)
    .map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`)
    .join("\n");
}

const source = `// 自动生成，勿手改。重跑：node apps/web/scripts/gen-file-icon-map.mjs
// 数据源：public/file-icon/{aliases.json,mimetypes/}

/** public 目录下实际存在的图标名（不含 .svg）。 */
export const FILE_ICON_NAMES: ReadonlySet<string> = new Set([
${emitStringArray(shipped)}
]);

/** 图标包提供的别名 → 实际图标名，用于 mime_type 直转失败时兜底。 */
export const FILE_ICON_ALIASES: Readonly<Record<string, string>> = {
${emitRecord(aliasMap)}
};

/** 扩展名 → 图标名。default-allow 后 mime_type 常为 null，这是主查找路径。 */
export const EXTENSION_ICONS: Readonly<Record<string, string>> = {
${emitRecord(extensionIcons)}
};
`;

fs.writeFileSync(output, source, "utf8");
console.log(
  `已生成 ${path.relative(process.cwd(), output)}：${shipped.length} 个图标 / ${Object.keys(aliasMap).length} 条别名 / ${Object.keys(extensionIcons).length} 个扩展名`,
);
