import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { systemApi } from "@/api/assets";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";

/** 服务端推的事件名（`apps/server/src/assets/events.rs` 是唯一事实源）。 */
const ASSET_EVENTS = ["analysis://done", "analysis://failed", "watch://changed"] as const;

/** 缩略图/颜色任务是逐个完成的，500ms 合并一次，避免一屏 100 个事件刷 100 次列表。 */
const FLUSH_MS = 500;

export type LiveStatus = "connecting" | "open" | "error";

/**
 * 订阅素材相关的 SSE：分析完成（缩略图/颜色就绪）与监控目录变更。
 *
 * 扫描进度不走这里——那是单个、会结束、频率高的状态，用 1s 轮询更好控。
 */
export function useLiveEvents(): LiveStatus {
  const baseUrl = useApiBaseUrl();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>("connecting");

  useEffect(() => {
    if (!baseUrl) {
      return;
    }

    const source = new EventSource(systemApi.eventsUrl(baseUrl));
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

    const onOpen = () => setStatus("open");
    const onError = () => setStatus("error");

    source.onopen = onOpen;
    // EventSource 自己会重连，这里只把状态显性化，不手动 close。
    source.onerror = onError;
    for (const name of ASSET_EVENTS) {
      source.addEventListener(name, schedule);
    }

    setStatus(source.readyState === EventSource.OPEN ? "open" : "connecting");

    return () => {
      for (const name of ASSET_EVENTS) {
        source.removeEventListener(name, schedule);
      }
      source.close();
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [baseUrl, queryClient]);

  return status;
}
