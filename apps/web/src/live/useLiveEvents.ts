import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { systemApi } from "@/api/assets";
import { getApiBaseUrl } from "@/api/client";
import { useLibraryStore } from "@/store/libraryStore";
import { NOTIFICATIONS_QUERY_KEY } from "@/pages/notifications/_/useNotifications";
import {
  subscribeLiveEvents,
  type LiveEventPayload,
  type LiveStatus,
} from "./session";

export type { LiveStatus } from "./session";

/** 缩略图/颜色任务是逐个完成的，500ms 合并一次，避免一屏 100 个事件刷 100 次列表。 */
const FLUSH_MS = 500;

/**
 * 订阅素材相关的 SSE：分析完成、监控变更、新通知。
 *
 * 连接由 {@link subscribeLiveEvents} 进程内单例托管——keepAlive 多开布局也不会
 * 再复制 EventSource。扫描进度不走这里（本地轮询）。
 */
export function useLiveEvents(): LiveStatus {
  const queryClient = useQueryClient();
  const libraryId = useLibraryStore((state) => state.id);
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [serverBase, setServerBase] = useState<string>();

  useEffect(() => {
    let alive = true;
    getApiBaseUrl()
      .then((url) => {
        if (alive) {
          setServerBase(url);
        }
      })
      .catch(() => {
        // 服务端未就绪：保持 connecting，不抛到渲染。
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!serverBase) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
      timer = null;
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    };

    const schedule = () => {
      if (timer === null) {
        timer = setTimeout(flush, FLUSH_MS);
      }
    };

    const onEvent = (payload: LiveEventPayload) => {
      if (payload.name === "notification://created") {
        void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
        return;
      }

      // 全局通道会收到所有库的分析事件；只刷新当前库，避免串库刷列表。
      if (payload.name === "analysis://done" || payload.name === "analysis://failed") {
        if (libraryId && payload.data) {
          try {
            const body = JSON.parse(payload.data) as { library_id?: string };
            if (body.library_id && body.library_id !== libraryId) {
              return;
            }
          } catch {
            // 载荷坏了也照刷：宁可多一次列表请求。
          }
        }
      }
      schedule();
    };

    const unsubscribe = subscribeLiveEvents(systemApi.eventsUrl(serverBase), {
      onEvent,
      onStatus: setStatus,
    });

    return () => {
      unsubscribe();
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [serverBase, queryClient, libraryId]);

  return status;
}
