import { API_CANDIDATES, HEALTH_PATH, HEALTH_TIMEOUT_MS } from "./config";
import { t } from "@/i18n/core";
import type { HealthPayload, HealthReply } from "./messages";

/**
 * 服务端连接发现。
 *
 * 桌面版按 18321–18331 依次占端口（D-066），扩展不知道这次用的是哪一个，
 * 所以只能探：先试上次成功的地址（一次请求），不行再把整个区间并行扫一遍。
 *
 * 只在 service worker 里用（它有 host_permissions；侧栏属于扩展页面，
 * 直连本机同样受权限与 CORS 约束，统一从后台走一条路）。
 */

/** 上次连上的地址存在 storage 里，service worker 被回收后不必重新扫全区间。 */
const STORAGE_KEY = "mediaforge.serverBaseUrl";

/** 进程内缓存：同一个 worker 生命周期里最快的一条路。 */
let lastGood: string | null = null;
let hydrated = false;

async function readRemembered(): Promise<string | null> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const value = stored[STORAGE_KEY];
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    // 测试环境或权限异常时退化成「每次都扫」，不影响功能。
    return null;
  }
}

async function remember(baseUrl: string | null): Promise<void> {
  lastGood = baseUrl;
  try {
    if (baseUrl === null) {
      await chrome.storage.local.remove(STORAGE_KEY);
    } else {
      await chrome.storage.local.set({ [STORAGE_KEY]: baseUrl });
    }
  } catch {
    // 同上：存不下来只是下次多扫一遍。
  }
}

/** 探一个地址；失败一律抛错，由调用方决定是「换下一个」还是「整体失败」。 */
async function probe(baseUrl: string): Promise<HealthPayload> {
  const response = await fetch(`${baseUrl}${HEALTH_PATH}`, {
    method: "GET",
    cache: "no-store",
    signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(t("server.httpError", { baseUrl, status: response.status }));
  }

  const health = (await response.json()) as HealthPayload;
  // 只要不是我们的服务端（别的进程占了首选端口也可能回 200），就不认。
  if (typeof health?.version !== "string") {
    throw new Error(t("server.notServer", { baseUrl }));
  }
  return health;
}

async function scanCandidates(): Promise<HealthReply> {
  const attempts = API_CANDIDATES.map((baseUrl) =>
    probe(baseUrl).then((health) => ({ baseUrl, health })),
  );

  try {
    // 并行扫：先应答的赢。本机连不上是立刻被拒的，最坏也就一个超时时间。
    const hit = await Promise.any(attempts);
    await remember(hit.baseUrl);
    return { ok: true, baseUrl: hit.baseUrl, health: hit.health };
  } catch {
    await remember(null);
    return {
      ok: false,
      error: t("server.offline"),
      tried: [...API_CANDIDATES],
    };
  }
}

/**
 * 取一份服务端连接状态。
 *
 * `force` 为 true 时忽略缓存地址，直接扫整个区间（用户点「重新检测」时用）。
 */
export async function connectServer(force = false): Promise<HealthReply> {
  if (!hydrated) {
    // 只在第一次用时读一次 storage：worker 冷启动后仍记得上次的端口。
    lastGood = lastGood ?? (await readRemembered());
    hydrated = true;
  }

  if (!force && lastGood !== null) {
    try {
      const health = await probe(lastGood);
      return { ok: true, baseUrl: lastGood, health };
    } catch {
      // 地址失效（服务端重启换了端口 / 已关闭）：继续往下扫。
      await remember(null);
    }
  }

  return scanCandidates();
}
