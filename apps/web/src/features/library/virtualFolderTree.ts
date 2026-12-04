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
