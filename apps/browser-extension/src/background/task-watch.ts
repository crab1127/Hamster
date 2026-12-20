import { t } from "@/i18n/core";
import type { CollectTaskView, RecentItem } from "@/shared/messages";
import { listCollect } from "./api";
import { settleRecent } from "./recent";

/**
 * 后台建出的任务（右键存图 / 截图 / hover 添加）的终态回写。
 *
 * 这些任务没有侧栏的轮询照看：建完只往「最近入库」写了一条 `collecting`，
 * 之后成没成、为什么失败没人更新。这里在 service worker 里轻量轮询
 * `GET /api/collect/tasks`，任务到终态后把对应条目改成 done / deduped / error。
 *
 * 可靠性：待跟踪列表放 `chrome.storage.local`（SW 会被回收），轮询定时器只活在
 * SW 存活期间；`chrome.alarms` 每分钟唤醒一次继续跟踪。
 */

const PENDING_KEY = "mediaforge.pendingTasks";
const POLL_MS = 2_000;
/** 超过这么久还没终态就按超时收尾，避免无限轮询。 */
const TASK_TTL_MS = 30 * 60 * 1000;
export const TASK_WATCH_ALARM = "mediaforge-task-watch";

interface PendingTask {
  taskId: string;
  /** 「最近入库」条目的 key。 */
  recentKey: string;
  startedAt: number;
}

let timer: ReturnType<typeof setInterval> | null = null;
let polling = false;

async function readPending(): Promise<PendingTask[]> {
  try {
    const stored = await chrome.storage.local.get(PENDING_KEY);
    const value = stored[PENDING_KEY];
    return Array.isArray(value) ? (value as PendingTask[]) : [];
  } catch {
    return [];
  }
}

async function writePending(list: PendingTask[]): Promise<void> {
  try {
    if (list.length === 0) {
      await chrome.storage.local.remove(PENDING_KEY);
    } else {
      await chrome.storage.local.set({ [PENDING_KEY]: list });
    }
  } catch {
    // 存不下只影响回写，不影响下载本身。
  }
}

function stopPolling(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

/** 登记一个刚建好的任务：终态后回写「最近入库」条目。 */
export async function trackTask(taskId: string, recentKey: string): Promise<void> {
  if (!taskId || !recentKey) {
    return;
  }
  const pending = await readPending();
  if (pending.some((entry) => entry.taskId === taskId)) {
    return;
  }
  pending.push({ taskId, recentKey, startedAt: Date.now() });
  await writePending(pending);
  ensurePolling();
}

/** 有挂起任务就启动轮询；SW 被回收后由 alarms / 模块加载重新拉起。 */
export function resumeTaskWatch(): void {
  void readPending().then((pending) => {
    if (pending.length > 0) {
      ensurePolling();
    }
  });
}

function ensurePolling(): void {
  if (timer !== null) {
    return;
  }
  timer = setInterval(() => void pollPending(), POLL_MS);
  void pollPending();
}

/** 任务进入终态后的「最近入库」状态；未终态（或 paused 仍可继续）返回 null。 */
function settledOutcome(
  task: CollectTaskView,
): { status: RecentItem["status"]; detail: string } | null {
  switch (task.state) {
    case "completed":
      return task.asset_id
        ? { status: "done", detail: t("recent.savedToLibrary") }
        : { status: "deduped", detail: t("recent.linkExists") };
    case "failed":
      return { status: "error", detail: task.error ?? t("tasks.failed") };
    case "cancelled":
      return { status: "error", detail: t("tasks.cancelled") };
    default:
      // queued / preparing / downloading / paused：paused 还能继续，先保持采集中。
      return null;
  }
}

async function pollPending(): Promise<void> {
  if (polling) {
    return;
  }
  polling = true;
  try {
    const pending = await readPending();
    if (pending.length === 0) {
      stopPolling();
      return;
    }
    const reply = await listCollect();
    if (!reply.ok) {
      return;
    }
    const byId = new Map(reply.data.map((task) => [task.id, task]));
    const now = Date.now();
    const remaining: PendingTask[] = [];
    for (const entry of pending) {
      const task = byId.get(entry.taskId);
      if (task) {
        const outcome = settledOutcome(task);
        if (outcome !== null) {
          await settleRecent(entry.recentKey, outcome.status, outcome.detail);
          continue;
        }
        if (task.state === "paused" && now - entry.startedAt > TASK_TTL_MS) {
          await settleRecent(entry.recentKey, "error", t("tasks.paused"));
          continue;
        }
        remaining.push(entry);
        continue;
      }
      // 列表里查不到（任务被删，或列表被截断）：等超时再收尾，不急着判失败。
      if (now - entry.startedAt > TASK_TTL_MS) {
        await settleRecent(entry.recentKey, "error", t("recent.taskTimeout"));
        continue;
      }
      remaining.push(entry);
    }
    await writePending(remaining);
    if (remaining.length === 0) {
      stopPolling();
    }
  } catch {
    // 网络抖动：下一轮再试，超时兜底会收尾。
  } finally {
    polling = false;
  }
}
