import type { VirtualFolderNodeDTO } from "@/api/types";

/** 拖进虚拟夹时用的 dataTransfer MIME；值为 JSON 字符串数组。 */
export const HDM_ASSET_IDS_MIME = "application/x-hdm-asset-ids";

export function findVirtualFolder(
  nodes: VirtualFolderNodeDTO[],
  id: string,
): VirtualFolderNodeDTO | undefined {
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const nested = findVirtualFolder(node.children, id);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

/** 在父级末尾插入节点；`parentId === null` 表示根级。 */
export function insertVirtualFolder(
  tree: VirtualFolderNodeDTO[],
  node: VirtualFolderNodeDTO,
  parentId: string | null = null,
): VirtualFolderNodeDTO[] {
  if (parentId === null) {
    return [...tree, { ...node, parent_id: undefined }];
  }
  return tree.map((item) => {
    if (item.id === parentId) {
      return {
        ...item,
        children: [...item.children, { ...node, parent_id: parentId }],
      };
    }
    return {
      ...item,
      children: insertVirtualFolder(item.children, node, parentId),
    };
  });
}

export function renameVirtualFolder(
  tree: VirtualFolderNodeDTO[],
  id: string,
  name: string,
): VirtualFolderNodeDTO[] {
  return tree.map((node) => {
    if (node.id === id) {
      return { ...node, name };
    }
    return { ...node, children: renameVirtualFolder(node.children, id, name) };
  });
}

/** 摘出节点（含子树），返回新树与被摘节点。 */
function extractVirtualFolder(
  tree: VirtualFolderNodeDTO[],
  id: string,
): { tree: VirtualFolderNodeDTO[]; node: VirtualFolderNodeDTO | null } {
  let extracted: VirtualFolderNodeDTO | null = null;
  const walk = (nodes: VirtualFolderNodeDTO[]): VirtualFolderNodeDTO[] => {
    const next: VirtualFolderNodeDTO[] = [];
    for (const node of nodes) {
      if (node.id === id) {
        extracted = node;
        continue;
      }
      next.push({ ...node, children: walk(node.children) });
    }
    return next;
  };
  return { tree: walk(tree), node: extracted };
}

/** 换父级 / 同级重排；`index` 省略则落到目标父级末尾。 */
export function moveVirtualFolder(
  tree: VirtualFolderNodeDTO[],
  id: string,
  parentId: string | null,
  index?: number,
): VirtualFolderNodeDTO[] {
  const { tree: without, node } = extractVirtualFolder(tree, id);
  if (!node) {
    return tree;
  }
  const moved: VirtualFolderNodeDTO = {
    ...node,
    parent_id: parentId ?? undefined,
  };
  const insertAt = (siblings: VirtualFolderNodeDTO[]): VirtualFolderNodeDTO[] => {
    const next = [...siblings];
    const at =
      index === undefined ? next.length : Math.max(0, Math.min(index, next.length));
    next.splice(at, 0, moved);
    return next;
  };
  if (parentId === null) {
    return insertAt(without);
  }
  const insertInto = (nodes: VirtualFolderNodeDTO[]): VirtualFolderNodeDTO[] =>
    nodes.map((item) => {
      if (item.id === parentId) {
        return { ...item, children: insertAt(item.children) };
      }
      return { ...item, children: insertInto(item.children) };
    });
  return insertInto(without);
}

/** 删除节点及其子孙。 */
export function removeVirtualSubtree(
  tree: VirtualFolderNodeDTO[],
  id: string,
): VirtualFolderNodeDTO[] {
  return tree
    .filter((node) => node.id !== id)
    .map((node) => ({
      ...node,
      children: removeVirtualSubtree(node.children, id),
    }));
}

/** 从根到目标的名称链（含自身），找不到则空数组。 */
export function virtualFolderBreadcrumb(
  nodes: VirtualFolderNodeDTO[],
  id: string,
): VirtualFolderNodeDTO[] {
  const walk = (
    list: VirtualFolderNodeDTO[],
    trail: VirtualFolderNodeDTO[],
  ): VirtualFolderNodeDTO[] | null => {
    for (const node of list) {
      const next = [...trail, node];
      if (node.id === id) {
        return next;
      }
      const hit = walk(node.children, next);
      if (hit) {
        return hit;
      }
    }
    return null;
  };
  return walk(nodes, []) ?? [];
}

/** 扁平化供选择器使用；`depth` 用于缩进。 */
export function flattenVirtualFolders(
  nodes: VirtualFolderNodeDTO[],
  depth = 0,
): Array<{ id: string; name: string; depth: number; asset_count: number }> {
  const out: Array<{ id: string; name: string; depth: number; asset_count: number }> = [];
  for (const node of nodes) {
    out.push({
      id: node.id,
      name: node.name,
      depth,
      asset_count: node.asset_count,
    });
    out.push(...flattenVirtualFolders(node.children, depth + 1));
  }
  return out;
}

export function parseAssetIdsTransfer(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}
