/** 地址栏 URL / 搜索解析。 */

import {
  keywordFromSearchUrl,
  resolveNonUrlToSearch,
  useSearchEngineStore,
} from "../searchEngineStore";

export function isUrlLike(input: string): boolean {
  return (
    /^(https?:\/\/|www\.)/i.test(input) ||
    /^localhost(:\d+)?/i.test(input) ||
    /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/i.test(input)
  );
}

export function normalizeWebUrl(input: string): string {
  const trimmed = input.trim();
  return trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
}

export function keywordFromAddressUrl(url: string): string | null {
  return keywordFromSearchUrl(url, useSearchEngineStore.getState().engines);
}

export { resolveNonUrlToSearch };
