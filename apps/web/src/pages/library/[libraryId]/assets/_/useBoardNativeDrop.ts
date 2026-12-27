import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isDesktop } from "@/lib/desktop";
import type { BoardPoint } from "@/api/types";

/**
 * 桌面端系统文件拖入画布：Tauri 接管 OS 级拖拽，HTML5 drop 收不到 Files，
 * 只能订阅 `onDragDropEvent`，并把物理像素坐标换算成 CSS 客户区坐标给画布定位。
 * 全局 `useFileDrop` 在画布路由上主动让位，避免重复触发扫描。
 */
export function useBoardNativeDrop(
  onDropPaths: (paths: string[], client: BoardPoint) => void,
): void {
  useEffect(() => {
    if (!isDesktop()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type !== "drop" || !payload.paths?.length) return;
        const ratio = window.devicePixelRatio || 1;
        onDropPaths(payload.paths, {
          x: payload.position.x / ratio,
          y: payload.position.y / ratio,
        });
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [onDropPaths]);
}
