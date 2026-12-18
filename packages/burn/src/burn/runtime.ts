/**
 * 运行时探测（一次性）。
 */

export type RuntimeKind = "node" | "quickjs" | "unknown"

function detectRuntime(): RuntimeKind {
  const g = globalThis as any
  // Node: process.versions.node
  if (g.process?.versions?.node) return "node"
  // QuickJS-ng / rust quickjs：通常注入 __QUICKJS__ 或 scriptArgs
  if (g.__QUICKJS__ || g.scriptArgs || g.quickjs) return "quickjs"
  return "unknown"
}

export const RUNTIME: RuntimeKind = detectRuntime()
export const IS_NODE = RUNTIME === "node"

/** 能力探测：不依赖版本号，直接看 API 是否存在 */
export const CAP = {
  fetch: typeof globalThis.fetch === "function",
  abort: typeof globalThis.AbortController === "function",
  textDecoder: typeof globalThis.TextDecoder === "function",
  headers: typeof globalThis.Headers === "function",
  urlSearchParams: typeof globalThis.URLSearchParams === "function",
} as const
