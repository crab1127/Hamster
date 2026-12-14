import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { tasksApi } from "@/api/assets";
import type { TaskSource } from "@/api/types";

export const TASKS_QUERY_KEY = ["tasks"] as const;

const RUNNING_POLL_MS = 1000;
const IDLE_POLL_MS = 5000;

/**
 * 任务中心数据源。
 *
 * 有活跃任务 1s 刷新；空闲 5s 慢轮询（角标唤醒）。
 */
export function useTasks({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: TASKS_QUERY_KEY,
    queryFn: tasksApi.summary,
    enabled,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) {
        return IDLE_POLL_MS;
      }
      return data.running + data.waiting > 0 ? RUNNING_POLL_MS : IDLE_POLL_MS;
    },
    refetchIntervalInBackground: false,
    staleTime: 500,
  });
}

export function useTaskBadge(enabled = true) {
  const query = useTasks({ enabled });
  const data = query.data;
  return {
    active: (data?.running ?? 0) + (data?.waiting ?? 0),
    failed: data?.failed ?? 0,
  };
}

export type TaskActionPayload = { source: TaskSource; id: string };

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
    mutationFn: (payload: TaskActionPayload) =>
      tasksApi.cancel(payload.source, payload.id),
    onSettled: invalidate,
  });

  const retry = useMutation({
    mutationFn: (payload: TaskActionPayload) =>
      tasksApi.retry(payload.source, payload.id),
    onSettled: invalidate,
  });

  const pause = useMutation({
    mutationFn: (payload: TaskActionPayload) =>
      tasksApi.pause(payload.source, payload.id),
    onSettled: invalidate,
  });

  const resume = useMutation({
    mutationFn: (payload: TaskActionPayload) =>
      tasksApi.resume(payload.source, payload.id),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: (payload: TaskActionPayload) =>
      tasksApi.remove(payload.source, payload.id),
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

  return { cancel, retry, pause, resume, remove, busy, error };
}
