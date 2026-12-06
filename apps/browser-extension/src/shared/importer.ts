import { describeApiError } from "./errors";
import type { ApiReply, ImportUrlResult } from "./messages";

/**
 * 图片批量入库的**单条状态机 + 并发 3 队列**（迭代 20 批次 5 / D-071）。
 *
 * 抽成不依赖 React / chrome 的纯逻辑，是为了让「状态怎么流转」这件事能被单独验证：
 * 侧栏只负责把 `transition` 出来的状态画到行上，队列本身不知道 UI 存在。
 *
 * 为什么并发 3 而不是全发：服务端 `POST /api/import/url` 是同步下载，一次几十个
 * 会把本机端口和上游站点同时压住；3 路是「明显比串行快、又不至于打满」的折中
 * （迭代 20 §4.2 定下的值）。
 */

/** 一条素材的入库状态。 */
export type ImportPhase = "idle" | "queued" | "running" | "done" | "deduped" | "error";

export interface ImportState {
  phase: ImportPhase;
  /** 成功 / 重复时的素材 id（点「在素材库中查看」用）。 */
  assetId: string | null;
  /** 失败时给用户看的一句话。 */
  error: string | null;
  /** 失败码，便于排查与按码重试。 */
  code: string | null;
}

export const IDLE: ImportState = { phase: "idle", assetId: null, error: null, code: null };
const QUEUED: ImportState = { phase: "queued", assetId: null, error: null, code: null };
const RUNNING: ImportState = { phase: "running", assetId: null, error: null, code: null };

export function isBusy(state: ImportState | undefined): boolean {
  return state?.phase === "queued" || state?.phase === "running";
}

export function isDone(state: ImportState | undefined): boolean {
  return state?.phase === "done" || state?.phase === "deduped";
}

/** 把服务端的 `ApiReply<ImportUrlResult>` 折成一条终态。 */
export function transition(reply: ApiReply<ImportUrlResult>): ImportState {
  if (!reply.ok) {
    return {
      phase: "error",
      assetId: null,
      error: describeApiError(reply.code, reply.message, reply.status),
      code: reply.code,
    };
  }
  return {
    phase: reply.data.deduped ? "deduped" : "done",
    assetId: reply.data.asset_id,
    error: null,
    code: null,
  };
}

/** 队列里的一个作业：只认 id 与 url，UI 细节由调用方带在闭包里。 */
export interface ImportJob {
  id: string;
  url: string;
  /** 期望文件名；服务端最终以魔数定扩展名。 */
  fileName?: string;
  /** 图片所在页面，服务端拿它当 Referer。 */
  referer?: string;
  /** 浏览器实际请求的地址；与入库地址不同时用它查原请求头。 */
  requestUrl?: string;
  /** 侧栏里显示的名字，写「最近入库」时用。 */
  label?: string;
}

/** 队列回调：状态一变就通知 UI（React 侧用它 setState）。 */
export interface ImportHooks {
  onState: (id: string, state: ImportState) => void;
  /** 真正发请求的函数（走 `chrome.runtime.sendMessage` → background）。 */
  send: (job: ImportJob) => Promise<ApiReply<ImportUrlResult>>;
  /** 每条结束（成功或失败）后调用，用来累计「已完成 N 条」。 */
  onSettled?: () => void;
}

export const DEFAULT_CONCURRENCY = 3;

/**
 * 跑一批作业，返回时所有条目都已进入终态。
 *
 * 实现是 N 个 worker 抢同一个递增游标：某个 worker 卡在慢图上时，其它 worker
 * 继续领后面的活，不会像 `chunk(3)` 那样被一条慢请求拖住整批。
 * 单个 `send` 抛错也按 error 收敛，不让一个异常把 `Promise.all` 打断。
 */
export async function runImportQueue(
  jobs: ImportJob[],
  hooks: ImportHooks,
  concurrency = DEFAULT_CONCURRENCY,
): Promise<void> {
  if (jobs.length === 0) {
    return;
  }

  // 先一次性把所有条目标成 queued：用户能立刻看到「这批都在排队」。
  for (const job of jobs) {
    hooks.onState(job.id, QUEUED);
  }

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= jobs.length) {
        return;
      }
      const job = jobs[index];
      hooks.onState(job.id, RUNNING);
      let state: ImportState;
      try {
        state = transition(await hooks.send(job));
      } catch (error) {
        state = {
          phase: "error",
          assetId: null,
          error: error instanceof Error ? error.message : String(error),
          code: "CLIENT_EXCEPTION",
        };
      }
      hooks.onState(job.id, state);
      hooks.onSettled?.();
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
}
