import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { notificationsApi } from "@/api/assets";

export const NOTIFICATIONS_QUERY_KEY = ["notifications"] as const;

/** 通知列表；有未读时 30s 兜底轮询，平时靠 SSE invalidate。 */
export function useNotifications({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: NOTIFICATIONS_QUERY_KEY,
    queryFn: notificationsApi.list,
    enabled,
    staleTime: 2_000,
    refetchInterval: (query) => {
      const unread = query.state.data?.unread ?? 0;
      return unread > 0 ? 30_000 : false;
    },
    refetchIntervalInBackground: false,
  });
}

export function useNotificationBadge(enabled = true) {
  const query = useNotifications({ enabled });
  return query.data?.unread ?? 0;
}

export function useNotificationActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
  };

  const markRead = useMutation({
    mutationFn: (id: string) => notificationsApi.markRead(id),
    onSettled: invalidate,
  });

  const markAllRead = useMutation({
    mutationFn: () => notificationsApi.markAllRead(),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: string) => notificationsApi.remove(id),
    onSettled: invalidate,
  });

  return { markRead, markAllRead, remove };
}
