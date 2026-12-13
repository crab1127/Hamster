import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { tasksApi } from "@/api/assets";
import type { TaskSource } from "@/api/types";

export const TASKS_QUERY_KEY = ["tasks"] as const;

/** 有任务在跑或排队时 1s 刷新；空闲时降频到 5s，绝不彻底停掉。 */
const RUNNING_POLL_MS = 1000;
const IDLE_POLL_MS = 5000;

/**
 * 任务中心数据源（迭代 28 / D-084）。
 *
 * 页面、侧栏角标共用同一个 query key，TanStack Query 只会发一次请求。
 *
 * 空闲也必须慢轮询：第一版「没有活跃任务就 return false」导致空闲时彻底停掉，
 * 之后无论是拖拽入库、watcher 触发的分析还是下载开始，角标都不会自己亮起来，
 * 用户必须手动刷新才能知道后台在干活。5s 一次本地聚合查询，代价可以忽略。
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
    // 窗口不在前台时不轮询，省电且不打扰。
    refetchIntervalInBackground: false,
    staleTime: 500,
  });
}

/** 侧栏角标：进行中 + 排队，以及失败数。任务在主库，始终可查。 */
export function useTaskBadge(enabled = true) {
  const query = useTasks({ enabled });
  const data = query.data;
  return {
    active: (data?.running ?? 0) + (data?.waiting ?? 0),
    failed: data?.failed ?? 0,
  };
}

/**
 * 取消 / 重试。
 *
 * 两个动作都只 invalidate 不本地改缓存：取消之后任务可能还在跑最后一帧，
 * 以服务端下一次返回为准，避免界面上「点了消失又冒出来」。
 */
export function useTaskActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
  };

  const cancel = useMutation({
    mutationFn: (payload: { source: TaskSource; id: string }) =>
      tasksApi.cancel(payload.source, payload.id),
    onSettled: invalidate,
  });

  const retry = useMutation({
    mutationFn: (payload: { source: TaskSource; id: string }) =>
      tasksApi.retry(payload.source, payload.id),
    onSettled: invalidate,
  });

  return { cancel, retry };
}
