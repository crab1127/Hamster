/**
 * 轻量 TypeScript 对象字面量解析器（零依赖）。
 *
 * 项目里的 i18n 资源与 types.ts 都是「规整的嵌套对象字面量」：key 为标识符或
 * 字符串字面量，叶子为字符串 / 简单类型注解。用带括号深度的状态机提取，避免
 * 依赖 TypeScript 编译器（v7 原生版不导出 AST API，v6/v7 混装路径不稳）。
 *
 * 只用于校验脚本，不追求覆盖完整 TS 语法。
 */

/** 提取源码中第一个 `const <name> = { ... }` 的对象体，返回扁平 Map<keyPath, value>。 */
export function parseObjectLiteral(text) {
  const start = text.indexOf("{");
  if (start < 0) throw new Error("未找到对象字面量起始 {");
  const out = new Map();
  const stack = [];
  let i = start + 1;
  const n = text.length;

  const skipWs = () => {
    while (i < n && /\s/.test(text[i])) i += 1;
  };
  // 读一个 key：标识符或引号字符串。返回 {name, quoted}。
  const readKey = () => {
    skipWs();
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i++];
      let s = "";
      while (i < n && text[i] !== quote) {
        if (text[i] === "\\") i += 1;
        s += text[i++];
      }
      i += 1; // 闭合引号
      return s;
    }
    let s = "";
    while (i < n && /[\w$]/.test(text[i])) s += text[i++];
    return s;
  };
  // 读一个字符串值（叶子），返回字符串；非字符串返回 null 并消费到 , 或 }。
  const readValue = () => {
    skipWs();
    if (text[i] === '"' || text[i] === "'" || text[i] === "`") {
      const quote = text[i++];
      let s = "";
      while (i < n && text[i] !== quote) {
        if (text[i] === "\\") {
          i += 1;
          const esc = text[i++];
          s += esc === "n" ? "\n" : esc === "t" ? "\t" : esc;
        } else {
          s += text[i++];
        }
      }
      i += 1;
      return s;
    }
    // 非字符串叶子（数字 / 布尔 / 类型引用）：吞掉直到 , 或 }。
    while (i < n && text[i] !== "," && text[i] !== "}") i += 1;
    return null;
  };

  while (i < n) {
    skipWs();
    if (text[i] === "}") {
      i += 1;
      stack.pop();
      continue;
    }
    if (text[i] === "{") {
      i += 1;
      stack.push(null);
      continue;
    }
    if (text[i] === ",") {
      i += 1;
      continue;
    }
    // 跳过 spread（...x）与注释行
    if (text.slice(i, i + 3) === "...") {
      while (i < n && text[i] !== "," && text[i] !== "}") i += 1;
      continue;
    }
    if (text.slice(i, i + 2) === "//") {
      while (i < n && text[i] !== "\n") i += 1;
      continue;
    }
    if (text.slice(i, i + 2) === "/*") {
      i += 2;
      while (i < n && text.slice(i, i + 2) !== "*/") i += 1;
      i += 2;
      continue;
    }

    const key = readKey();
    skipWs();
    if (text[i] === "?") i += 1; // 可选字段
    skipWs();
    if (text[i] === ":") {
      i += 1;
      skipWs();
      if (text[i] === "{") {
        i += 1;
        stack.push(key);
      } else {
        const value = readValue();
        if (value !== null) {
          const parts = [...stack.filter(Boolean), key];
          out.set(parts.join("."), value);
        }
      }
    } else {
      // 非 key 内容（如 import type 行末尾），跳到下一行
      while (i < n && text[i] !== "\n" && text[i] !== ",") i += 1;
    }
  }
  return out;
}

/** 解析 Rust struct 字段名（供契约脚本复用）：返回 Map<structName, Set<fieldName>>。 */
export function parseRustStructs(files) {
  const result = new Map();
  for (const { name, text } of files) {
    let current = null;
    let rename = null;
    let skip = false;
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/pub struct (\w+)\s*\{/);
      if (m) {
        current = m[1];
        result.set(current, new Set());
        continue;
      }
      if (!current) continue;
      if (/^\s*\}/.test(line)) {
        current = null;
        continue;
      }
      if (/^\s*#\[serde\(/.test(line)) {
        const r = line.match(/rename\s*=\s*"([^"]+)"/);
        if (r) rename = r[1];
        if (/\bskip_serializing\b(?!_if)/.test(line) || /\bskip\b(?!_serializing)/.test(line)) {
          skip = true;
        }
        continue;
      }
      if (/^\s*\/\//.test(line) || line.trim() === "") continue;
      const f = line.match(/pub (\w+)\s*:/);
      if (f) {
        if (!skip) result.get(current).add(rename ?? f[1]);
        rename = null;
        skip = false;
      }
    }
  }
  return result;
}

/** 解析 TS interface 字段名：返回 Map<interfaceName, Set<fieldName>>。 */
export function parseTsInterfaces(text) {
  const result = new Map();
  const re = /(?:export\s+)?interface\s+(\w+)\s*\{/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    const fields = new Set();
    let depth = 1;
    let i = re.lastIndex;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") depth -= 1;
      else if (text[i] === "/" && text[i + 1] === "/") {
        while (i < text.length && text[i] !== "\n") i += 1;
      } else if (depth === 1) {
        const fm = text.slice(i).match(/^\s*(\w+)\s*\??\s*:/);
        if (fm) {
          fields.add(fm[1]);
          i += fm[0].length;
          continue;
        }
      }
      i += 1;
    }
    result.set(name, fields);
    re.lastIndex = i;
  }
  return result;
}
