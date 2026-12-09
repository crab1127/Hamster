import type { ReactNode } from "react";
import { WindowControls } from "./WindowControls";

/**
 * 各模块顶栏：与侧栏同色、无分割线；右侧挂窗口控件（仅桌面端显示）。
 */
export function ModuleHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <header
      data-tauri-drag-region="deep"
      className="flex h-9 shrink-0 select-none items-center bg-sidebar px-3 text-sidebar-foreground"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="truncate text-[12px] font-semibold tracking-tight">{title}</span>
        {children}
      </div>
      <WindowControls />
    </header>
  );
}
