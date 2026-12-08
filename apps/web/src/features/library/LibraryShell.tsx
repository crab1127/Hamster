import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { Progress } from "@hdm/ui/components/progress";
import { FileDropLayer } from "@/features/assets/FileDropLayer";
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
    <div className="pointer-events-auto absolute bottom-5 right-5 z-40 w-64 rounded-xl border border-border bg-popover p-3.5 text-xs shadow-float">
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
    <div className="pointer-events-none absolute right-5 top-3 z-40 rounded-full border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] text-destructive backdrop-blur">
      实时更新已断开，正在重连…
    </div>
  );
}

/**
 * 素材库外壳：左侧一级导航 + 右侧内容区（内容区内部再分「网格 / 详情栏」两栏）。
 * 视图即 pathname（全部 / 采集 / 回收站 / 文件夹 / 合集 / 设置）；壳只负责导航、扫描与实时通道。
 */
export function LibraryShell() {
  return (
    <ScanProvider>
      <div className="relative flex h-full overflow-hidden bg-background text-foreground">
        <LibrarySidebar />
        <div className="relative flex min-w-0 flex-1 flex-col">
          <Outlet />
          <ScanToast />
          <LiveHint />
        </div>
        {/* 覆盖整窗（含侧栏）：拖到哪都能落，和「添加文件/文件夹」同一条扫描链路。 */}
        <FileDropLayer />
      </div>
    </ScanProvider>
  );
}
