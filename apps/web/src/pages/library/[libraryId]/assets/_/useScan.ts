import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { assetsApi } from "@/api/assets";
import { TASKS_QUERY_KEY } from "@/pages/tasks/_/useTasks";
import { describeError } from "@/lib/errors";
import { notify } from "@/lib/desktop";
import type { ScanMode, ScanState, ScanStatusResponse } from "@/api/types";

/** 轮询间隔：扫描本身按批处理，1s 足够跟手又不会打爆接口。 */
const POLL_INTERVAL_MS = 1000;

const FINAL_STATES: ScanState[] = ["done", "failed", "cancelled"];

function isFinal(state: ScanState): boolean {
  return FINAL_STATES.includes(state);
}

export interface UseScanResult {
  status: ScanStatusResponse | null;
  scanning: boolean;
  error: string | null;
  /** 传入从原生对话框拿到的路径，立即发起扫描并开始轮询。返回是否成功受理。 */
  startScan: (paths: string[], mode?: ScanMode, options?: StartScanOptions) => Promise<boolean>;
  cancelScan: () => Promise<void>;
  reset: () => void;
}

export interface StartScanOptions {
  /** 复制 / 移动进库后按源目录层级建虚拟文件夹（服务端做）。 */
  mirrorFolders?: boolean;
}

/**
 * 扫描任务的最小状态机：发起 → 轮询 → 终态刷新列表 + 通知。
 *
 * 扫描进度只来自 `GET /status`，不用 SSE：进度事件量大，轮询更好控。
 */
export function useScan(): UseScanResult {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<ScanStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanIdRef = useRef<string | null>(null);
  const aliveRef = useRef(true);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // 组件卸载时停掉定时器并标记失效，避免对着已卸载组件 setState。
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      stopTimer();
    };
  }, [stopTimer]);

  const poll = useCallback(
    async (scanId: string) => {
      stopTimer();

      async function tick(): Promise<void> {
        try {
          const next = await assetsApi.scanStatus(scanId);
          // 组件已卸载，或期间又发起了新扫描，旧结果直接丢弃。
          if (!aliveRef.current || scanIdRef.current !== scanId) {
            return;
          }
          setStatus(next);

          if (isFinal(next.state)) {
            scanIdRef.current = null;
            await queryClient.invalidateQueries({ queryKey: ["assets"] });
            // 复制/移动导入会在扫描末尾提交镜像出来的虚拟夹树，完成后必须重取，
            // 否则左侧要到下次手动刷新才看得到新文件夹。
            await queryClient.invalidateQueries({ queryKey: ["virtual-folders"] });
            await queryClient.invalidateQueries({ queryKey: ["watch-roots"] });
            if (next.state === "done") {
              // `scanned` 是「处理过」不是「入库」，曾经把两者混用（全重复时会报入库 N 个）。
              const parts = [`入库 ${next.inserted} 个`];
              if (next.mirrored_folders > 0) {
                parts.push(`新建文件夹 ${next.mirrored_folders} 个`);
              }
              if (next.filtered > 0) {
                parts.push(`被规则过滤 ${next.filtered} 个`);
              }
              if (next.skipped > 0) {
                parts.push(`跳过 ${next.skipped} 个`);
              }
              void notify("扫描完成", parts.join("，"));
            } else if (next.state === "failed") {
              setError(next.error ?? "扫描失败");
            }
            return;
          }

          timerRef.current = setTimeout(() => void tick(), POLL_INTERVAL_MS);
        } catch (cause) {
          if (!aliveRef.current || scanIdRef.current !== scanId) {
            return;
          }
          scanIdRef.current = null;
          setError(describeError(cause));
        }
      }

      await tick();
    },
    [queryClient, stopTimer],
  );

  const startScan = useCallback(
    async (paths: string[], mode: ScanMode = "index", options?: StartScanOptions) => {
      const cleaned = paths.map((path) => path.trim()).filter((path) => path.length > 0);
      if (cleaned.length === 0) {
        return false;
      }

      setError(null);
      try {
        const { scan_id } = await assetsApi.scan(
          cleaned,
          mode,
          options?.mirrorFolders ?? false,
        );
        // 立刻让任务中心的角标亮起来，不必等下一次慢轮询。
        void queryClient.invalidateQueries({ queryKey: TASKS_QUERY_KEY });
        scanIdRef.current = scan_id;
        setStatus({ scan_id, scanned: 0, total: 0, inserted: 0, filtered: 0, skipped: 0, mirrored_folders: 0, state: "running" });
        void poll(scan_id);
        return true;
      } catch (cause) {
        setError(describeError(cause));
        return false;
      }
    },
    [poll, queryClient],
  );

  const cancelScan = useCallback(async () => {
    const scanId = scanIdRef.current;
    if (!scanId) {
      return;
    }
    try {
      await assetsApi.cancelScan(scanId);
      // 状态由下一次轮询带回 cancelled，这里不抢先改。
    } catch (cause) {
      setError(describeError(cause));
    }
  }, []);

  const reset = useCallback(() => {
    stopTimer();
    scanIdRef.current = null;
    setStatus(null);
    setError(null);
  }, [stopTimer]);

  return {
    status,
    scanning: status?.state === "running",
    error,
    startScan,
    cancelScan,
    reset,
  };
}
