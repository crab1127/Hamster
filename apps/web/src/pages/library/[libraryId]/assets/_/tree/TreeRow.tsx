import { translate } from "@/i18n";
import type { CSSProperties, DragEvent, ReactNode } from "react";
import type { DraggableAttributes, DraggableSyntheticListeners } from "@dnd-kit/core";
import { ChevronRight, FolderInput } from "lucide-react";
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
  /** 拖拽落点为“放进去”：目标行整体激活成容器，不画插入线。 */
  dropActive?: boolean;
  /** 拖拽落点在行的上/下边缘，表示“插到这个位置之前/之后”。 */
  dropEdge?: "before" | "after";
  /** dnd-kit 的 sortable 注入项：节点 ref、位移样式与手势监听。 */
  sortableRef?: (node: HTMLElement | null) => void;
  sortableStyle?: CSSProperties;
  sortableAttributes?: DraggableAttributes;
  sortableListeners?: DraggableSyntheticListeners;
  /** 正在被 dnd-kit 拖起（原位置半透明，浮层由 DragOverlay 渲染）。 */
  sorting?: boolean;
  /** 素材卡片通过原生 HTML5 拖入虚拟夹归类。 */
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
  sortableRef,
  sortableStyle,
  sortableAttributes,
  sortableListeners,
  sorting,
  onDragOver,
  onDragLeave,
  onDrop,
}: TreeRowProps) {
  const style: CSSProperties = { paddingLeft: 4 + depth * ROW_INDENT, ...sortableStyle };
  const editing = Boolean(labelNode);

  const body = (
    <div
      ref={sortableRef}
      className={cx(
        "group/row relative flex h-8 items-center rounded-md pr-1 transition-colors",
        active ? "bg-primary/10" : "hover:bg-sidebar-accent/60",
        dropActive &&
          "bg-primary/12 outline-2 -outline-offset-2 outline-dashed outline-primary/70",
        sorting && "opacity-60",
        loading && "opacity-70",
      )}
      style={style}
      {...sortableAttributes}
      {...sortableListeners}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dropEdge && !dropActive && (
        // 插入位指示线：只在排序时出现，画在行间空隙正中；嵌套时整行作为容器激活，不画线。
        <span
          aria-hidden
          className={cx(
            "pointer-events-none absolute right-1 left-0.5 z-10 flex items-center",
            dropEdge === "before" ? "-top-[3px]" : "-bottom-[3px]",
          )}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
          <span className="h-0.5 flex-1 rounded-full bg-primary" />
        </span>
      )}
      {expandable ? (
        <button
          type="button"
          aria-label={expanded ? translate("收起") : translate("展开")}
          onClick={(event) => {
            event.stopPropagation();
            onToggle?.();
          }}
          className={cx(
            "flex size-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-sidebar-accent hover:text-foreground",
            dropActive ? "text-primary" : "text-muted-foreground/60",
          )}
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
          actions || dropActive ? "pr-7" : "pr-1.5",
          active
            ? "font-medium text-primary"
            : "text-muted-foreground group-hover/row:text-foreground",
        );
        const content = (
          <>
            <span
              className={cx(
                "flex size-[18px] shrink-0 items-center justify-center rounded-[5px] transition-colors",
                dropActive
                  ? "bg-primary/20 text-primary"
                  : kind === "physical"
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

      {dropActive ? (
        // 嵌入目标：用“放入”图标替换 ⋯ 菜单，明确松手后会成为该夹的子项。
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded bg-primary/15 text-primary"
        >
          <FolderInput className="size-3.5" />
        </span>
      ) : (
        actions && (
          <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
            {actions}
          </div>
        )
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
