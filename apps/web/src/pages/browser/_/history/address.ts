/** 地址栏 URL / 搜索解析。 */

import {
  keywordFromSearchUrl,
  resolveNonUrlToSearch,
  useSearchEngineStore,
} from "../searchEngineStore";

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const DOMAIN_RE = /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/i;

export function isUrlLike(input: string): boolean {
  if (/^(https?:\/\/|www\.)/i.test(input)) return true;
  if (/^localhost(:\d+)?/i.test(input)) return true;
  if (!DOMAIN_RE.test(input)) return false;
  const host = (input.split(/[/:?#]/)[0] ?? "").toLowerCase();
  if (IPV4_RE.test(host)) return true;
  // 主机部分必须含字母且顶级域是字母/TLD（punycode），排除 3.14、v2.0 这类版本号/小数
  return /[a-z]/.test(host) && /\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(host);
}

export function normalizeWebUrl(input: string): string {
  const trimmed = input.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function keywordFromAddressUrl(url: string): string | null {
  return keywordFromSearchUrl(url, useSearchEngineStore.getState().engines);
}

export { resolveNonUrlToSearch };
