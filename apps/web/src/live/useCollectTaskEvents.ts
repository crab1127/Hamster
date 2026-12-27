import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { systemApi, tasksApi } from "@/api/assets";
import { getApiBaseUrl } from "@/api/client";
import type {
  DownloadState,
  DownloadTaskDTO,
  TaskItemDTO,
  TaskState,
  TaskSummaryDTO,
} from "@/api/types";
import { useCurrentLibraryId } from "@/api/useCurrentLibrary";
import {
  subscribeLiveEvents,
  type LiveEventPayload,
  type LiveStatus,
} from "./session";

export type { LiveStatus } from "./session";

/** 一批「需要重新拉全量」的事件合并成一次请求。 */
const FLUSH_MS = 300;

const DOWNLOAD_STATES = new Set<DownloadState>([
  "queued",
  "preparing",
  "downloading",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);

const TERMINAL_STATES = new Set<DownloadState>(["completed", "failed", "cancelled"]);

type TaskChangePayload = {
  task_id: string;
  library_id?: string;
  state: DownloadState;
  progress: number;
};

function toTaskState(state: DownloadState): TaskState {
  switch (state) {
    case "queued":
    case "preparing":
    case "downloading":
      return "running";
    case "paused":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
    case "cancelled":
      return "failed";
  }
}

function summarize(items: TaskItemDTO[], base: TaskSummaryDTO): TaskSummaryDTO {
  const active = items.filter((item) => item.state === "running");
  return {
    ...base,
    running: active.length,
    waiting: items.filter((item) => item.state === "waiting").length,
    failed: items.filter((item) => item.state === "failed").length,
    completed: items.filter((item) => item.state === "completed").length,
    total_speed_bps: active.reduce((sum, item) => sum + (item.speed_bps ?? 0), 0),
    items,
  };
}

/**
 * 订阅下载任务变化（`collect://task-changed`）。
 *
 * 进度直接写进 `["collect","tasks"]` 和 `["tasks"]` 两份缓存，**不发请求**；
 * 只有终态 / 未知任务 / 坏载荷才 invalidate，拿服务端的完整字段
 * （error / asset_id / file_path）。这样下载时不会再有每秒一次的 `tasks` 请求。
 *
 * 与 `useLiveEvents` 分开：那条 hook 会连带刷 `["assets"]`，
 * 下载进度每秒一次会把素材列表也一起打爆。
 * EventSource 仍由 `subscribeLiveEvents` 单例托管，多订户共享一条连接。
 *
 * 返回连接状态，供调用方展示实时通道是否可用。
 */
export function useCollectTaskEvents(): LiveStatus {
  const queryClient = useQueryClient();
  const libraryId = useCurrentLibraryId();
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [serverBase, setServerBase] = useState<string>();
  const libraryRef = useRef(libraryId);
  useEffect(() => {
    libraryRef.current = libraryId;
  }, [libraryId]);

  useEffect(() => {
    let alive = true;
    getApiBaseUrl()
      .then((url) => {
        if (alive) {
          setServerBase(url);
        }
      })
      .catch(() => {
        // 服务端未就绪：保持 connecting，页面只显示离线标记，不再轮询。
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!serverBase) {
      return;
    }

    let invalidateTimer: ReturnType<typeof setTimeout> | null = null;
    const invalidated = new Set<string>();

    const scheduleInvalidate = () => {
      if (invalidateTimer !== null) {
        return;
      }
      invalidateTimer = setTimeout(() => {
        invalidateTimer = null;
        void queryClient.invalidateQueries({ queryKey: ["collect", "tasks"] });
        void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      }, FLUSH_MS);
    };

    const onEvent = (payload: LiveEventPayload) => {
      if (payload.name !== "collect://task-changed") {
        return;
      }

      let change: TaskChangePayload;
      try {
        change = JSON.parse(payload.data) as TaskChangePayload;
      } catch {
        scheduleInvalidate();
        return;
      }
      if (!change?.task_id || !DOWNLOAD_STATES.has(change.state)) {
        scheduleInvalidate();
        return;
      }
      // 全局通道会收到所有库的任务事件；只处理当前库。
      if (change.library_id && libraryRef.current && change.library_id !== libraryRef.current) {
        return;
      }

      const progress = Number.isFinite(change.progress)
        ? Math.min(1, Math.max(0, change.progress))
        : 0;
      const terminal = TERMINAL_STATES.has(change.state);

      const collectRows = queryClient.getQueryData<DownloadTaskDTO[]>(["collect", "tasks"]);
      const knownCollect = collectRows?.some((row) => row.id === change.task_id) ?? false;
      if (knownCollect) {
        queryClient.setQueryData<DownloadTaskDTO[]>(["collect", "tasks"], (rows) =>
          rows?.map((row) =>
            row.id === change.task_id
              ? { ...row, state: change.state, progress: Math.max(row.progress, progress) }
              : row,
          ),
        );
      }

      const summary = queryClient.getQueryData<TaskSummaryDTO>(["tasks"]);
      const downloadTaskId = tasksApi.downloadId(change.task_id);
      const knownSummary =
        summary?.items.some((item) => item.source === "download" && item.id === downloadTaskId) ??
        false;
      if (summary && knownSummary) {
        queryClient.setQueryData<TaskSummaryDTO>(["tasks"], (current) => {
          if (!current) {
            return current;
          }
          const items = current.items.map((item) =>
            item.source === "download" && item.id === downloadTaskId
              ? { ...item, state: toTaskState(change.state), phase: change.state, progress }
              : item,
          );
          return summarize(items, current);
        });
      }

      // 终态才有 error / asset_id / file_path；新任务则缓存里还没有这一行。
      // 两种情况下各拉一次全量，不按进度反复 invalidate。
      const key = `${change.task_id}:${change.state}`;
      if ((terminal || (!knownCollect && !knownSummary)) && !invalidated.has(key)) {
        if (invalidated.size > 200) {
          invalidated.clear();
        }
        invalidated.add(key);
        scheduleInvalidate();
      }
    };

    const unsubscribe = subscribeLiveEvents(systemApi.eventsUrl(serverBase), {
      onEvent,
      onStatus: setStatus,
    });

    return () => {
      unsubscribe();
      if (invalidateTimer !== null) {
        clearTimeout(invalidateTimer);
      }
    };
  }, [serverBase, queryClient]);

  return status;
}
