import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pushRecentItem, requestCollectCreate, requestCollectList, requestImport } from "@/shared/client";
import { fileNameOf } from "@/shared/media";
import type { MediaItem } from "@/shared/media";
import { runImportQueue } from "@/shared/importer";
import type { ImportJob, ImportState } from "@/shared/importer";
import type { ApiReply, CollectTaskView, ImportUrlResult, RecentItem } from "@/shared/messages";

/**
 * 侧栏的入库编排（迭代 20 批次 5 / D-071）。
 *
 * 两路分开，但共用一份「选中集合」：
 * - 图片 → `POST /api/import/url`，并发 3 队列，每条一个状态机（shared/importer.ts）
 * - 音视频 → `POST /api/collect/tasks`（yt-dlp），建完任务轮询 `GET /api/collect/tasks`
 *   更新进度。视频页常是 `blob:` 流，所以另有「采集本页」用页面地址建一个任务。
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

/** 轮询间隔：服务端进度本身 1s 更新一次，2s 足够且不会给本机造成压力。 */
const POLL_MS = 2_000;

interface Scoped<T> {
  key: string;
  value: T;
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

  /** 每条图片导入完成都往「最近入库」补一条。 */
  const sendImport = useCallback(
    async (job: ImportJob): Promise<ApiReply<ImportUrlResult>> => {
      const reply = await requestImport(
        {
          url: job.url,
          referer: job.referer,
          file_name: job.fileName,
        },
        job.requestUrl,
      );
      const status: RecentItem["status"] = !reply.ok
        ? "error"
        : reply.data.deduped
          ? "deduped"
          : "done";
      pushRecentItem({
        key: `image|${job.url}`,
        kind: "image",
        label: job.label || fileNameOf(job.url),
        url: job.url,
        status,
        detail: reply.ok ? reply.data.asset_id : `${reply.code}: ${reply.message}`,
        at: Date.now(),
      });
      return reply;
    },
    [],
  );

  /** 建一个采集任务并纳入轮询。 */
  const startCollect = useCallback(
    async (
      url: string,
      kind: "video" | "audio" | "page",
      label: string,
      formatId?: string,
    ) => {
      setCreating(true);
      try {
        const reply = await requestCollectCreate({
          url,
          title: kind === "page" ? pageTitle || undefined : label,
          // 解析面板选中的格式（`137+ba` 这种）。服务端会再洗一遍才拼进 `-f`。
          format_id: formatId,
        });
        if (!reply.ok) {
          // 建任务失败也记一条，侧栏重开时能看到原因。
          pushRecentItem({
            key: `${kind}|${url}`,
            kind: kind === "page" ? "page" : kind,
            label,
            url,
            status: "error",
            detail: `${reply.code}: ${reply.message}`,
            at: Date.now(),
          });
          return;
        }
        const task = reply.data;
        taskIdsRef.current.add(task.id);
        setTasks((prev) => [task, ...prev.filter((entry) => entry.id !== task.id)]);
        pushRecentItem({
          key: `${kind}|${url}`,
          kind: kind === "page" ? "page" : kind,
          label,
          url,
          status: "collecting",
          detail: task.id,
          at: Date.now(),
        });
      } finally {
        setCreating(false);
      }
    },
    [pageTitle],
  );

  /**
   * 入库选中项。
   *
   * 图片走并发 3 队列；音视频去重后逐个建 collect 任务（直链可采）。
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

      const images = chosen.filter((item) => item.kind === "image");
      const media = chosen.filter((item) => item.kind !== "image");

      setRunning(true);
      try {
        if (images.length > 0) {
          const jobs: ImportJob[] = images.map((item) => ({
            id: item.id,
            url: item.url,
            fileName: fileNameOf(item.url),
            referer: pageUrl || undefined,
            // DOM 把 AVIF 换成可入库的 WebP/JPEG 后，请求头还在浏览器实际加载的那条上。
            requestUrl: item.thumbnailUrl ?? item.url,
            label: item.label,
          }));
          await runImportQueue(jobs, { onState: setState, send: sendImport });
        }
        if (media.length > 0) {
          const seen = new Set<string>();
          for (const item of media) {
            const kind = item.kind;
            if (kind === "image" || seen.has(item.url)) {
              continue;
            }
            seen.add(item.url);
            await startCollect(item.url, kind, item.label);
          }
        }
      } finally {
        setRunning(false);
        clearSelection();
      }
    },
    [running, selected, importStates, setState, sendImport, pageUrl, startCollect, clearSelection],
  );

  /** 整页采集：B 站 / YouTube 这类页面的 `blob:` 流只能靠页面地址解析。 */
  const collectPage = useCallback(() => {
    if (!pageUrl) {
      return;
    }
    void startCollect(pageUrl, "page", pageTitle || fileNameOf(pageUrl));
  }, [pageUrl, pageTitle, startCollect]);

  /**
   * 解析面板里「下载」一个图片直链：走同步 import，不建 yt-dlp 任务。
   *
   * `referer` 用解析时的页面地址——很多图床没有 Referer 就 403，
   * 而用户拖进来的链接正是从那个页面复制的。
   */
  const importDirect = useCallback(
    async (url: string, label: string, referer?: string) => {
      setCreating(true);
      try {
        return await sendImport({
          id: `probe|${url}`,
          url,
          fileName: fileNameOf(url),
          referer,
          requestUrl: url,
          label,
        });
      } finally {
        setCreating(false);
      }
    },
    [sendImport],
  );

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
      setTasks((prev) =>
        prev.map((task) => {
          const fresh = byId.get(task.id);
          return fresh ?? task;
        }),
      );
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [hasActive]);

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
    importDirect,
  };
}
