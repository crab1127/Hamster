import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { Progress } from "@hdm/ui/components/progress";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useDefaultLayout,
} from "@hdm/ui/components/resizable";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Content } from "@/components/content";
import { useLiveEvents } from "@/live/useLiveEvents";
import type { PageMeta } from "@/router/protectedRoute";
import { FileDropLayer } from "./_/FileDropLayer";
import { LibrarySidebar } from "./_/LibrarySidebar";
import { ScanProvider, useScanContext } from "./_/ScanProvider";

/** 模块级缓存：侧栏切走后再回来，保留侧栏/列表滚动与扫描态。 */
export const meta: PageMeta = {
  keepAlive: true,
};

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

/** 实时通道断了要显性提示：缩略图/监控刷新都会静默失效。 */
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
 * 素材模块布局：顶栏 + 可拖拽三栏壳（库侧栏 | 内容 Outlet；右侧详情在 LibraryView）+ 扫描/拖放。
 */
export default function AssetsLayout() {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "hdm-assets-shell",
    onlySaveAfterUserInteractions: true,
  });

  return (
    <ScanProvider>
      <ModuleHeader title="素材" />
      <Content className="relative flex min-h-0 flex-1">
        <ResizablePanelGroup
          orientation="horizontal"
          className="h-full min-h-0 w-full"
          defaultLayout={defaultLayout}
          onLayoutChanged={onLayoutChanged}
        >
          <ResizablePanel
            id="assets-sidebar"
            defaultSize={248}
            minSize={180}
            maxSize={400}
            groupResizeBehavior="preserve-pixel-size"
            className="min-h-0"
          >
            <LibrarySidebar />
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel id="assets-main" minSize={320} className="min-h-0">
            <div className="relative flex h-full min-h-0 min-w-0 flex-col">
              <Outlet />
              <ScanToast />
              <LiveHint />
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
        <FileDropLayer />
      </Content>
    </ScanProvider>
  );
}
