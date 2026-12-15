import { cn } from "cn"
import type { ReactNode } from "react"
/**
 * 各模块顶栏：与侧栏同色、无分割线；右侧挂窗口控件（仅桌面端显示）。
 *
 * `title` 既可以是文案，也可以是一个交互节点（素材模块的顶栏标题就是库切换器）。
 */
export function ModuleHeader({
  title,
  children,
  className,
}: {
  title?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <header
      data-tauri-drag-region="deep"
      className={cn(
        "flex h-10 shrink-0 items-center gap-2 pr-44 select-none",
        className
      )}
    >
      {title && (
        <span className="flex min-w-0 pl-4 shrink-0 items-center gap-1.5 truncate text-[12px] font-semibold tracking-tight">
          {title}
        </span>
      )}
      {children}
    </header>
  )
}
