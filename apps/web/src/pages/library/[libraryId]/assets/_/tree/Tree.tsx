import type { ReactNode } from "react";

export interface TreeRenderContext {
  depth: number;
  expanded: boolean;
}

export interface TreeProps<T> {
  items: T[];
  /** 取稳定 key（虚拟夹=节点 id，物理目录=rootId|rel）。 */
  getKey: (item: T) => string;
  /** 同步子节点；懒加载的层级改用 `renderChildren`。 */
  getChildren?: (item: T) => T[] | undefined;
  /** 是否显示展开箭头（默认看 getChildren 是否有内容）。 */
  getExpandable?: (item: T) => boolean;
  depth?: number;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  renderRow: (item: T, ctx: TreeRenderContext) => ReactNode;
  /** 覆盖默认递归：用于展开时才请求子级的懒加载树。 */
  renderChildren?: (item: T, ctx: TreeRenderContext) => ReactNode;
  className?: string;
}

/**
 * 受控递归树。只管层级、展开与缩进；行内容与子级内容都通过 render prop 注入，
 * 因此同一棵树可以承载「已加载好的虚拟夹」和「按需拉取的磁盘子目录」。
 */
export function Tree<T>({
  items,
  getKey,
  getChildren,
  getExpandable,
  depth = 0,
  expanded,
  onToggle,
  renderRow,
  renderChildren,
  className,
}: TreeProps<T>) {
  if (items.length === 0) {
    return null;
  }

  return (
    <ul className={className ?? "space-y-0.5"} role="tree">
      {items.map((item) => {
        const key = getKey(item);
        const isExpanded = expanded.has(key);
        const children = getChildren?.(item);
        const expandable =
          getExpandable?.(item) ??
          (children !== undefined && children.length > 0);
        const ctx: TreeRenderContext = { depth, expanded: isExpanded };

        let childContent: ReactNode = null;
        if (isExpanded) {
          if (renderChildren) {
            childContent = renderChildren(item, ctx);
          } else if (children && children.length > 0) {
            childContent = (
              <Tree
                items={children}
                getKey={getKey}
                getChildren={getChildren}
                getExpandable={getExpandable}
                depth={depth + 1}
                expanded={expanded}
                onToggle={onToggle}
                renderRow={renderRow}
                renderChildren={renderChildren}
              />
            );
          }
        }

        return (
          <li key={key} role="treeitem" aria-expanded={expandable ? isExpanded : undefined}>
            {renderRow(item, ctx)}
            {childContent}
          </li>
        );
      })}
    </ul>
  );
}
