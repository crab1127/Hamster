import { translate } from "@/i18n";
import type { CSSProperties, DragEvent, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@hdm/ui/components/context-menu";
import { cx } from "./cx";
import type { TreeKind } from "./types";

/** 每层缩进；比一级菜单更紧凑，侧栏 248px 仍能放下三级。 */
export const ROW_INDENT = 14;

export interface TreeRowProps {
  depth: number;
  kind: TreeKind;
  icon: ReactNode;
  label: string;
  /** 替换标签文本的节点（行内重命名 / 新建输入框）。 */
  labelNode?: ReactNode;
  /** 悬停 title：物理=绝对路径，虚拟可省略。 */
  hint?: string;
  count?: number;
  /** 名称后的额外徽标（如「监」「虚」）。 */
  badge?: ReactNode;
  active?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  loading?: boolean;
  onToggle?: () => void;
  onOpen?: () => void;
  /** 右侧悬停操作区（通常是 ⋯ 菜单）。 */
  actions?: ReactNode;
  /** 右键菜单内容（ContextMenuItem 列表；不含 Root/Trigger/Content）。 */
  contextMenu?: ReactNode;
  /** 拖拽落点高亮（整行，表示“放进去”）。 */
  dropActive?: boolean;
  /** 拖拽落点在行的上/下边缘，表示“插到这个位置之前/之后”。 */
  dropEdge?: "before" | "after";
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}

/**
 * 文件夹树的统一行视觉：展开箭头 + 类型图标 + 名称 + 计数 + 悬停操作 + 右键菜单。
 * 物理与虚拟共用，能力差异只由 `actions` / `contextMenu` 的内容体现。
 */
export function TreeRow({
  depth,
  kind,
  icon,
  label,
  labelNode,
  hint,
  count,
  badge,
  active,
  expandable,
  expanded,
  loading,
  onToggle,
  onOpen,
  actions,
  contextMenu,
  dropActive,
  dropEdge,
  draggable,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: TreeRowProps) {
  const style: CSSProperties = { paddingLeft: 4 + depth * ROW_INDENT };
  const editing = Boolean(labelNode);

  const body = (
    <div
      className={cx(
        "group/row relative flex h-8 items-center rounded-md pr-1 transition-colors",
        active ? "bg-primary/10" : "hover:bg-sidebar-accent/60",
        dropActive && "bg-primary/15 ring-2 ring-primary/60",
        loading && "opacity-70",
      )}
      style={style}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dropEdge && (
        // 插入位指示线：起点对齐图标，避免看起来像“整行选中”。
        <span
          aria-hidden
          className={cx(
            "pointer-events-none absolute right-1 left-2 h-0.5 rounded-full bg-primary",
            dropEdge === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      )}
      {expandable ? (
        <button
          type="button"
          aria-label={expanded ? translate("收起") : translate("展开")}
          onClick={(event) => {
            event.stopPropagation();
            onToggle?.();
          }}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-sidebar-accent hover:text-foreground"
        >
          <ChevronRight
            className={cx(
              "size-3 transition-transform duration-150",
              expanded && "rotate-90",
            )}
            aria-hidden
          />
        </button>
      ) : (
        <span className="size-5 shrink-0" aria-hidden />
      )}

      {(() => {
        const labelClass = cx(
          "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[5px] px-1.5 text-left text-[13px] transition-colors",
          actions ? "pr-7" : "pr-1.5",
          active
            ? "font-medium text-primary"
            : "text-muted-foreground group-hover/row:text-foreground",
        );
        const content = (
          <>
            <span
              className={cx(
                "flex size-[18px] shrink-0 items-center justify-center rounded-[5px]",
                kind === "physical"
                  ? "bg-emerald-500/10 text-emerald-600"
                  : "bg-sky-500/10 text-sky-600",
              )}
            >
              {icon}
            </span>
            {labelNode ?? <span className="truncate">{label}</span>}
            {badge}
            {typeof count === "number" && (
              <span className="ml-auto shrink-0 pl-1 text-[10px] tabular-nums text-muted-foreground/70">
                {count}
              </span>
            )}
          </>
        );

        // 编辑态用 div 承载，避免 <input> 嵌在 <button> 里。
        return editing ? (
          <div className={labelClass}>{content}</div>
        ) : (
          <button type="button" onClick={onOpen} title={hint ?? label} className={labelClass}>
            {content}
          </button>
        );
      })()}

      {actions && (
        <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
          {actions}
        </div>
      )}
    </div>
  );

  if (!contextMenu) {
    return body;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={body} />
      <ContextMenuContent style={{ width: 196, minWidth: 196 }}>{contextMenu}</ContextMenuContent>
    </ContextMenu>
  );
}
