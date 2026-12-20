import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pushRecentItem, requestCollectCreate, requestCollectList } from "@/shared/client";
import { describeApiError } from "@/shared/errors";
import { fileNameOf } from "@/shared/media";
import type { MediaItem } from "@/shared/media";
import { t } from "@/i18n/core";
import type {
  CollectCreateRequest,
  CollectTaskView,
  RecentItem,
} from "@/shared/messages";
import type { ImportState } from "@/shared/importer";

/**
 * 侧栏的入库编排（迭代 20 批次 5 / D-071，R1 起统一走任务）。
 *
 * 嗅探到的图片 / 视频 / 音频统一建 `direct` 任务（`POST /api/collect/tasks`），
 * 不再走同步的 `/api/import/url`：任务有排队、进度、失败原因与重试，且和主窗
 * 采集页共用一套任务中心。建完任务轮询 `GET /api/collect/tasks` 更新进度，
 * 再把任务状态折回卡片状态（排队 / 进行中 / 已入库 / 失败）。
 *
 * 状态都按 `scopeKey`（标签页 + URL + 刷新序号）隔离：换页 / 刷新后勾选与
 * 已完成状态自动归零，避免上一页的「已入库」贴到这一页的同名资源上。
 */

const EMPTY_STATES: Record<string, ImportState> = {};
const EMPTY_SELECTION: ReadonlySet<string> = new Set();

/** 采集任务的终态：到了就不再轮询它。 */
function isTerminal(task: CollectTaskView): boolean {
  return (
    task.state === "completed" ||
    task.state === "failed" ||
    task.state === "cancelled" ||
    task.state === "paused"
  );
}

/** 服务端任务状态 → 侧栏卡片状态。 */
function taskToState(task: CollectTaskView): ImportState {
  switch (task.state) {
    case "queued":
      return { phase: "queued", assetId: null, error: null, code: null };
    case "preparing":
    case "downloading":
      return { phase: "running", assetId: null, error: null, code: null };
    case "completed":
      return task.asset_id
        ? { phase: "done", assetId: task.asset_id, error: null, code: null }
        : { phase: "deduped", assetId: null, error: null, code: null };
    case "failed":
      return {
        phase: "error",
        assetId: null,
        error: task.error ?? t("tasks.failed"),
        code: "TASK_FAILED",
      };
    case "cancelled":
      return { phase: "error", assetId: null, error: t("tasks.cancelled"), code: "CANCELLED" };
    case "paused":
      return { phase: "error", assetId: null, error: t("tasks.paused"), code: "PAUSED" };
  }
}

/** 轮询间隔：服务端进度本身 1s 更新一次，2s 足够且不会给本机造成压力。 */
const POLL_MS = 2_000;

interface Scoped<T> {
  key: string;
  value: T;
}

/** 建任务时顺带写入「最近入库」的展示信息。 */
export interface CollectMeta {
  label: string;
  recentKind: RecentItem["kind"];
}

function requestUrl(request: CollectCreateRequest): string {
  if (request.kind === "torrent") {
    return request.selection.token;
  }
  if (request.kind === "screenshot") {
    return request.selection.page_url ?? "screenshot";
  }
  return request.selection.url;
}

interface CollectOptions {
  /** 浏览器实际加载的地址（原图与页面缩略图不同时）用于查原站请求头。 */
  requestUrl?: string;
  /** 绑定到卡片条目：任务状态变化时同步折回该条目的导入状态。 */
  itemId?: string;
}

interface TaskBinding {
  itemId: string;
  recentKind: RecentItem["kind"];
  label: string;
  url: string;
}

export function useIngest(scopeKey: string, pageUrl: string, pageTitle: string) {
  const [selection, setSelection] = useState<Scoped<Set<string>>>({
    key: "",
    value: new Set(),
  });
  const [states, setStates] = useState<Scoped<Record<string, ImportState>>>({
    key: "",
    value: {},
  });
  const [tasks, setTasks] = useState<CollectTaskView[]>([]);
  const [running, setRunning] = useState(false);
  const [creating, setCreating] = useState(false);

  // 采集任务不属于某个页面：切页后仍要继续显示进度（用户可能在别的标签页等下载）。
  const taskIdsRef = useRef<Set<string>>(new Set());
  const tasksRef = useRef<CollectTaskView[]>([]);
  const taskBindingsRef = useRef<Map<string, TaskBinding>>(new Map());

  const commitTasks = useCallback((next: CollectTaskView[]) => {
    tasksRef.current = next;
    setTasks(next);
  }, []);

  /** 只有当前 scope 的勾选 / 状态才算数：换页后旧数据自然失效，无需在 effect 里清空。 */
  const selected = selection.key === scopeKey ? selection.value : EMPTY_SELECTION;
  const importStates = states.key === scopeKey ? states.value : EMPTY_STATES;

  const toggle = useCallback(
    (id: string) => {
      setSelection((prev) => {
        const base = prev.key === scopeKey ? prev.value : new Set<string>();
        const next = new Set(base);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return { key: scopeKey, value: next };
      });
    },
    [scopeKey],
  );

  const selectMany = useCallback(
    (ids: string[], checked: boolean) => {
      setSelection((prev) => {
        const base = prev.key === scopeKey ? prev.value : new Set<string>();
        const next = new Set(base);
        for (const id of ids) {
          if (checked) {
            next.add(id);
          } else {
            next.delete(id);
          }
        }
        return { key: scopeKey, value: next };
      });
    },
    [scopeKey],
  );

  const clearSelection = useCallback(() => {
    setSelection({ key: scopeKey, value: new Set() });
  }, [scopeKey]);

  const setState = useCallback(
    (id: string, state: ImportState) => {
      setStates((prev) => ({
        key: scopeKey,
        value: { ...(prev.key === scopeKey ? prev.value : {}), [id]: state },
      }));
    },
    [scopeKey],
  );

  /** 建一个采集任务（新契约 `{kind, selection}`）并纳入轮询。 */
  const startCollect = useCallback(
    async (request: CollectCreateRequest, meta: CollectMeta, options?: CollectOptions) => {
      const url = requestUrl(request);
      setCreating(true);
      try {
        const reply = await requestCollectCreate(request, options?.requestUrl);
        if (!reply.ok) {
          const message = describeApiError(reply.code, reply.message, reply.status);
          const detail = `${reply.code}: ${reply.message}`;
          if (options?.itemId) {
            setState(options.itemId, {
              phase: "error",
              assetId: null,
              error: message,
              code: reply.code,
            });
          }
          // 建任务失败也记一条，侧栏重开时能看到原因。
          pushRecentItem({
            key: `${meta.recentKind}|${url}`,
            kind: meta.recentKind,
            label: meta.label,
            url,
            status: "error",
            detail,
            at: Date.now(),
          });
          return;
        }
        const task = reply.data;
        taskIdsRef.current.add(task.id);
        if (options?.itemId) {
          taskBindingsRef.current.set(task.id, {
            itemId: options.itemId,
            recentKind: meta.recentKind,
            label: meta.label,
            url,
          });
          setState(options.itemId, taskToState(task));
        }
        commitTasks([task, ...tasksRef.current.filter((entry) => entry.id !== task.id)]);
        pushRecentItem({
          key: `${meta.recentKind}|${url}`,
          kind: meta.recentKind,
          label: meta.label,
          url,
          status: "collecting",
          detail: task.id,
          at: Date.now(),
        });
      } finally {
        setCreating(false);
      }
    },
    [commitTasks, setState],
  );

  /**
   * 入库选中项。
   *
   * 图片、视频、音频统一建 `direct` 任务（嗅探到的是直链资源）：图片不再走同步
   * import，任务完成后自动入库；卡片状态跟任务状态走。
   * 已完成（done/deduped）的条目不再重发，但失败项可以重新勾选重试。
   */
  const importSelected = useCallback(
    async (items: MediaItem[]) => {
      if (running) {
        return;
      }
      const chosen = items.filter(
        (item) =>
          selected.has(item.id) &&
          importStates[item.id]?.phase !== "done" &&
          importStates[item.id]?.phase !== "deduped" &&
          importStates[item.id]?.phase !== "running" &&
          importStates[item.id]?.phase !== "queued",
      );
      if (chosen.length === 0) {
        return;
      }

      setRunning(true);
      try {
        const seen = new Set<string>();
        for (const item of chosen) {
          if (seen.has(item.url)) {
            continue;
          }
          seen.add(item.url);
          await startCollect(
            {
              kind: "direct",
              selection: {
                url: item.url,
                referer: pageUrl || undefined,
                file_name: fileNameOf(item.url),
                file_type: item.kind,
              },
            },
            { label: item.label || fileNameOf(item.url), recentKind: item.kind },
            // DOM 把 AVIF 换成可入库的 WebP/JPEG 后，请求头还在浏览器实际加载的那条上。
            { requestUrl: item.thumbnailUrl ?? item.url, itemId: item.id },
          );
        }
      } finally {
        setRunning(false);
        clearSelection();
      }
    },
    [running, selected, importStates, pageUrl, startCollect, clearSelection],
  );

  /** 整页采集：B 站 / YouTube 这类页面的 `blob:` 流只能靠页面地址解析。 */
  const collectPage = useCallback(() => {
    if (!pageUrl) {
      return;
    }
    void startCollect(
      {
        kind: "ytdlp",
        selection: { url: pageUrl, title: pageTitle || undefined },
      },
      { label: pageTitle || fileNameOf(pageUrl), recentKind: "page" },
      { requestUrl: pageUrl },
    );
  }, [pageUrl, pageTitle, startCollect]);

  // 只在「还有非终态任务」时开轮询；派生布尔做依赖，避免 tasks 一变就重建定时器。
  const hasActive = useMemo(() => tasks.some((task) => !isTerminal(task)), [tasks]);

  useEffect(() => {
    if (!hasActive) {
      return;
    }
    let disposed = false;
    const poll = async () => {
      const reply = await requestCollectList();
      if (disposed || !reply.ok) {
        return;
      }
      const byId = new Map(reply.data.map((task) => [task.id, task]));
      let changed = false;
      const next = tasksRef.current.map((task) => {
        const fresh = byId.get(task.id);
        if (!fresh) {
          return task;
        }
        const taskChanged =
          fresh.state !== task.state ||
          fresh.progress !== task.progress ||
          fresh.asset_id !== task.asset_id ||
          fresh.error !== task.error;
        if (taskChanged) {
          changed = true;
        }
        const binding = taskBindingsRef.current.get(fresh.id);
        if (binding && taskChanged) {
          setState(binding.itemId, taskToState(fresh));
          if (!isTerminal(task) && isTerminal(fresh)) {
            const status: RecentItem["status"] =
              fresh.state === "completed"
                ? fresh.asset_id
                  ? "done"
                  : "deduped"
                : "error";
            pushRecentItem({
              key: `${binding.recentKind}|${binding.url}`,
              kind: binding.recentKind,
              label: binding.label,
              url: binding.url,
              status,
              detail:
                fresh.state === "completed"
                  ? (fresh.asset_id ?? "")
                  : (fresh.error ?? fresh.state),
              at: Date.now(),
            });
          }
        }
        return fresh;
      });
      if (changed) {
        commitTasks(next);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [hasActive, commitTasks, setState]);

  return {
    selected,
    importStates,
    tasks,
    running,
    creating,
    toggle,
    selectMany,
    clearSelection,
    importSelected,
    collectPage,
    startCollect,
  };
}
