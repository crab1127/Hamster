import { cn } from "cn";
import type { ReactNode } from "react";
/**
 * 各模块顶栏：与侧栏同色、无分割线；右侧挂窗口控件（仅桌面端显示）。
 */
export function ModuleHeader({
  title,
  children,
  className,
}: {
  title?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header
      data-tauri-drag-region="deep"
      className={cn("flex h-9 shrink-0 select-none items-center gap-2 pr-36", className)}
    >
      {title && (
        <span className="shrink-0 truncate text-[12px] font-semibold tracking-tight">{title}</span>
      )}
      {children}
    </header>
  );
}
