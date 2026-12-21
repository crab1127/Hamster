import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { tasksApi } from "@/api/assets";
import { useCollectTaskEvents } from "@/live/useCollectTaskEvents";

export const TASKS_QUERY_KEY = ["tasks"] as const;

/** 模型 / 工具安装没有 SSE，安装中才保留慢轮询；下载任务走事件驱动。 */
const MODEL_TOOL_POLL_MS = 1000;
/** SSE 只推状态和进度；直播录制的体积 / 速度 / 时长靠短轮询补上。 */
const LIVE_POLL_MS = 2000;

/**
 * 任务中心数据源。
 *
 * 下载任务由 `collect://task-changed` 直接更新缓存，不再定时请求；
 * 只有模型 / 工具安装期间保留 1 秒轮询（这两类任务暂未接入 SSE）。
 */
export function useTasks({ enabled = true }: { enabled?: boolean } = {}) {
  // 全局角标 / 任务中心都挂这条订阅：下载进度走 SSE，顺带同步本查询缓存。
  useCollectTaskEvents();

  const query = useQuery({
    queryKey: TASKS_QUERY_KEY,
    queryFn: tasksApi.summary,
    enabled,
    refetchInterval: (current) => {
      const items = current.state.data?.items ?? [];
      const modelToolActive = items.some(
        (item) =>
          item.source !== "download" &&
          (item.state === "running" || item.state === "waiting"),
      );
      if (modelToolActive) {
        return MODEL_TOOL_POLL_MS;
      }
      const liveRecording = items.some(
        (item) =>
          (item.engine_code === "ffmpeg" || item.engine === "直播") &&
          (item.phase === "preparing" || item.phase === "downloading"),
      );
      return liveRecording ? LIVE_POLL_MS : false;
    },
    // 录制还在跑时，窗口被挡住也要刷新体积和速度。
    refetchIntervalInBackground: true,
    staleTime: 500,
  });

  const liveRecording = (query.data?.items ?? []).some(
    (item) =>
      (item.engine_code === "ffmpeg" || item.engine === "直播") &&
      (item.phase === "preparing" || item.phase === "downloading"),
  );
  const refetch = query.refetch;
  useEffect(() => {
    if (!enabled || !liveRecording) {
      return;
    }
    // SSE 每秒改缓存，React Query 的 refetchInterval 会被重置，直播体积/速度改走独立轮询。
    const id = window.setInterval(() => {
      void refetch();
    }, LIVE_POLL_MS);
    return () => window.clearInterval(id);
  }, [enabled, liveRecording, refetch]);

  return query;
}

export function useTaskBadge(enabled = true) {
  const query = useTasks({ enabled });
  const data = query.data;
  return {
    active: (data?.running ?? 0) + (data?.waiting ?? 0),
    failed: data?.failed ?? 0,
  };
}

/** 控制动作入参：复合任务 id（`download:…` / `model:…` / `tool:…`）。 */
export type TaskActionPayload = { id: string };

/**
 * 取消 / 重试 / 暂停 / 继续 / 删除。
 * 一律 invalidate，以服务端下一帧为准。
 */
export function useTaskActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
  };

  const cancel = useMutation({
    mutationFn: (payload: TaskActionPayload) => tasksApi.cancel(payload.id),
    onSettled: invalidate,
  });

  const retry = useMutation({
    mutationFn: (payload: TaskActionPayload) => tasksApi.retry(payload.id),
    onSettled: invalidate,
  });

  const pause = useMutation({
    mutationFn: (payload: TaskActionPayload) => tasksApi.pause(payload.id),
    onSettled: invalidate,
  });

  const resume = useMutation({
    mutationFn: (payload: TaskActionPayload) => tasksApi.resume(payload.id),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: (payload: TaskActionPayload) => tasksApi.remove(payload.id),
    onSettled: invalidate,
  });

  const busy =
    cancel.isPending ||
    retry.isPending ||
    pause.isPending ||
    resume.isPending ||
    remove.isPending;

  const error =
    cancel.error ?? retry.error ?? pause.error ?? resume.error ?? remove.error;

  return {
    cancel,
    retry,
    pause,
    resume,
    remove,
    busy,
    error,
  };
}
