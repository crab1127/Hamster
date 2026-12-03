import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { Progress } from "@hdm/ui/components/progress";
import { ScanProvider, useScanContext } from "@/features/assets/ScanProvider";
import { useLiveEvents } from "@/features/live/useLiveEvents";
import { LibrarySidebar } from "./LibrarySidebar";

/** 扫描进度浮层：扫描中常驻，结束后 4s 自动收起（失败保留，等用户看到）。 */
function ScanToast() {
  const { status, scanning, error, cancelScan, reset } = useScanContext();

  useEffect(() => {
    if (!status || scanning || status.state === "failed") {
      return;
    }
    const timer = setTimeout(reset, 4000);
    return () => clearTimeout(timer);
  }, [status, scanning, reset]);

  if (!status && !error) {
    return null;
  }

  const percent =
    status && status.total > 0 ? Math.min(100, Math.round((status.scanned / status.total) * 100)) : 0;

  return (
    <div className="pointer-events-auto absolute bottom-14 right-4 z-40 w-64 border border-border bg-popover p-3 text-xs shadow-lg">
      {scanning && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium">正在扫描</span>
            <button type="button" className="text-muted-foreground underline" onClick={() => void cancelScan()}>
              取消
            </button>
          </div>
          <Progress value={percent} />
          <p className="text-muted-foreground">
            {status?.scanned ?? 0}
            {status && status.total > 0 ? ` / ${status.total}` : ""} 个文件
          </p>
        </div>
      )}

      {!scanning && status?.state === "done" && (
        <div className="flex items-center justify-between gap-2">
          <span>扫描完成，处理 {status.scanned} 个文件</span>
          <button type="button" className="text-muted-foreground hover:text-foreground" onClick={reset}>
            关闭
          </button>
        </div>
      )}
      {!scanning && status?.state === "cancelled" && <span>扫描已取消</span>}
      {error && (
        <div className="flex items-start justify-between gap-2">
          <span className="text-destructive">{error}</span>
          <button type="button" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={reset}>
            关闭
          </button>
        </div>
      )}
    </div>
  );
}

/** 实时通道断了要显性提示：缩略图/监控刷新都会静默失效，不提示等于骗人。 */
function LiveHint() {
  const status = useLiveEvents();
  if (status !== "error") {
    return null;
  }
  return (
    <div className="pointer-events-none absolute right-4 top-2 z-40 border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
      实时更新已断开，正在重连…
    </div>
  );
}

/**
 * 素材库的两栏壳：左侧一级导航 + 右侧内容区。
 * 每个菜单都是独立路由（`/library/index`、`/library/unused`、`/library/collections/:id`），
 * 壳只负责导航、扫描状态与实时通道，不掺业务数据。
 */
export function LibraryShell() {
  return (
    <ScanProvider>
      <div className="flex h-screen overflow-hidden bg-background text-foreground">
        <LibrarySidebar />
        <div className="relative flex min-w-0 flex-1 flex-col">
          <Outlet />
          <ScanToast />
          <LiveHint />
        </div>
      </div>
    </ScanProvider>
  );
}
