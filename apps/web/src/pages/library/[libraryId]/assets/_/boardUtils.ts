import type {
  AssetDTO,
  BoardAssetSummary,
  BoardContent,
  BoardEdgeDTO,
  BoardEdgeSide,
  BoardNodeDTO,
  BoardNodeType,
  BoardPoint,
} from "@/api/types";

export type BoardTool =
  | "select"
  | "pan"
  | "text"
  | "note"
  | "group"
  | "shape"
  | "free-arrow";

export type BoardShapeKind = "rect" | "ellipse" | "diamond";

/** 自动排列：按行（单行横排）/ 按列（单列竖排）/ 按网格（近方形网格）。 */
export type BoardArrangeMode = "row" | "column" | "grid";

/** 自动排列的节点间距（画布坐标像素）。 */
const ARRANGE_GAP = 40;
/** 判断「同一行」的纵坐标容差：超过则视为另一行。 */
const ARRANGE_ROW_TOLERANCE = 24;

/** 最近打开的画布，供素材库「加入画布」默认选中目标。 */
const LAST_BOARD_KEY = "hdm.board.lastOpened";

export function loadLastBoardId(): string | null {
  try {
    return localStorage.getItem(LAST_BOARD_KEY);
  } catch {
    return null;
  }
}

export function saveLastBoardId(boardId: string): void {
  try {
    localStorage.setItem(LAST_BOARD_KEY, boardId);
  } catch {
    // 隐私模式下静默降级
  }
}

export interface BoardSelection {
  nodeIds: string[];
  edgeIds: string[];
}

/** JSON Canvas 的 6 色调色板；键 "1"–"6" 与 Obsidian Canvas 一致。 */
export const BOARD_COLORS = [
  { key: "", label: "默认" },
  { key: "1", label: "红" },
  { key: "2", label: "橙" },
  { key: "3", label: "黄" },
  { key: "4", label: "绿" },
  { key: "5", label: "蓝" },
  { key: "6", label: "紫" },
] as const;

const PALETTE: Record<string, string> = {
  "1": "#e05a5a",
  "2": "#e08b3c",
  "3": "#cfb23f",
  "4": "#4fa36b",
  "5": "#469bb5",
  "6": "#9872c4",
};

/** 把调色板键或十六进制色解析为描边与半透明填充。 */
export function resolveBoardColor(color?: string | null): {
  stroke?: string;
  fill?: string;
} {
  if (!color) return {};
  const hex = PALETTE[color] ?? (color.startsWith("#") ? color : undefined);
  if (!hex) return {};
  return { stroke: hex, fill: `${hex}26` };
}

export function defaultSize(
  nodeType: BoardNodeType,
  shapeKind?: string,
  variant?: string,
): { width: number; height: number } {
  switch (nodeType) {
    case "text":
      if (variant === "note") return { width: 200, height: 140 };
      if (variant === "plain") return { width: 220, height: 56 };
      return { width: 240, height: 120 };
    case "group":
      return { width: 320, height: 200 };
    case "shape":
      return shapeKind === "ellipse"
        ? { width: 200, height: 140 }
        : { width: 220, height: 140 };
    case "link":
      return { width: 240, height: 140 };
    default:
      return { width: 172, height: 148 };
  }
}

/** 装饰元素不计入节点数、不进列表视图。 */
export function isDecorative(node: BoardNodeDTO): boolean {
  return node.type === "group" || node.type === "shape";
}

export function itemCount(nodes: BoardNodeDTO[]): number {
  return nodes.filter((node) => !isDecorative(node)).length;
}

export function visibleListNodes(nodes: BoardNodeDTO[]): BoardNodeDTO[] {
  return nodes.filter((node) => !isDecorative(node));
}

export function assetSummary(asset: AssetDTO): BoardAssetSummary {
  return {
    id: asset.id,
    file_name: asset.file_name,
    kind: asset.kind ?? "file",
    extension: asset.extension,
    width: asset.width,
    height: asset.height,
    has_thumbnail: Boolean(asset.has_thumbnail),
    source_url: asset.source_url,
  };
}

/** 序列化整图：所有契约字段都要带上，否则保存会被静默丢弃。 */
export function toContent(
  nodes: BoardNodeDTO[],
  edges: BoardEdgeDTO[],
): BoardContent {
  return {
    nodes: nodes.map((node) => ({
      id: node.id,
      type: node.type,
      text: node.text,
      asset_id: node.asset?.id,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      z: node.z,
      color: node.color,
      variant: node.variant,
      shape_kind: node.shape_kind,
      fill: node.fill,
      stroke: node.stroke,
      stroke_width: node.stroke_width,
      locked: node.locked,
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      source_node_id: edge.source_node_id,
      target_node_id: edge.target_node_id,
      from_side: edge.from_side,
      to_side: edge.to_side,
      from_end: edge.from_end,
      to_end: edge.to_end,
      label: edge.label,
      color: edge.color,
      from_point: edge.from_point,
      to_point: edge.to_point,
      kind: edge.kind,
      style: edge.style,
      stroke_width: edge.stroke_width,
    })),
  };
}

export function nextZ(nodes: BoardNodeDTO[]): number {
  return nodes.reduce((max, node) => Math.max(max, node.z), 0) + 1;
}

/** 在视口中央附近避让已有节点，按行网格落位。 */
export function placementPositions(
  count: number,
  center: BoardPoint,
  existing: BoardNodeDTO[],
  size: { width: number; height: number },
): BoardPoint[] {
  const gap = 36;
  const stepX = size.width + gap;
  const stepY = size.height + gap;
  const cols = Math.max(1, Math.floor(760 / stepX));
  const occupied = new Set(
    existing.map((node) => `${Math.round(node.x / 24)}:${Math.round(node.y / 24)}`),
  );
  const startX = Math.round(center.x - (cols * stepX) / 2);
  const startY = Math.round(center.y - stepY / 2);
  const positions: BoardPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const baseCol = i % cols;
    const row = Math.floor(i / cols);
    let x = startX + baseCol * stepX;
    let y = startY + row * stepY;
    // 若目标位置已占用，顺行右移直到空位，避免压住画布现有内容。
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (!occupied.has(`${Math.round(x / 24)}:${Math.round(y / 24)}`)) break;
      x += stepX;
      if ((x - startX) / stepX >= cols) {
        x = startX;
        y += stepY;
      }
    }
    occupied.add(`${Math.round(x / 24)}:${Math.round(y / 24)}`);
    positions.push({ x, y });
  }
  return positions;
}

export function anchorPoint(
  node: BoardNodeDTO,
  side?: string | null,
): BoardPoint {
  switch (side) {
    case "top":
      return { x: Math.round(node.x + node.width / 2), y: Math.round(node.y) };
    case "bottom":
      return { x: Math.round(node.x + node.width / 2), y: Math.round(node.y + node.height) };
    case "left":
      return { x: Math.round(node.x), y: Math.round(node.y + node.height / 2) };
    default:
      return { x: Math.round(node.x + node.width), y: Math.round(node.y + node.height / 2) };
  }
}

/** 箭头端点吸附：命中节点（含边缘外扩容差）时返回节点 id、最近边与吸附坐标。 */
export function snapArrowPoint(
  point: BoardPoint,
  nodes: BoardNodeDTO[],
  margin = 16,
): { nodeId: string; side: BoardEdgeSide; point: BoardPoint } | null {
  let best: { node: BoardNodeDTO; side: BoardEdgeSide; distance: number; point: BoardPoint } | null =
    null;
  for (const node of nodes) {
    if (node.type === "group") continue;
    if (
      point.x < node.x - margin ||
      point.x > node.x + node.width + margin ||
      point.y < node.y - margin ||
      point.y > node.y + node.height + margin
    ) {
      continue;
    }
    const sides: { side: BoardEdgeSide; distance: number; point: BoardPoint }[] = [
      {
        side: "left",
        distance: Math.abs(point.x - node.x),
        point: {
          x: Math.round(node.x),
          y: Math.round(Math.min(node.y + node.height - 8, Math.max(node.y + 8, point.y))),
        },
      },
      {
        side: "right",
        distance: Math.abs(point.x - (node.x + node.width)),
        point: {
          x: Math.round(node.x + node.width),
          y: Math.round(Math.min(node.y + node.height - 8, Math.max(node.y + 8, point.y))),
        },
      },
      {
        side: "top",
        distance: Math.abs(point.y - node.y),
        point: {
          x: Math.round(Math.min(node.x + node.width - 8, Math.max(node.x + 8, point.x))),
          y: Math.round(node.y),
        },
      },
      {
        side: "bottom",
        distance: Math.abs(point.y - (node.y + node.height)),
        point: {
          x: Math.round(Math.min(node.x + node.width - 8, Math.max(node.x + 8, point.x))),
          y: Math.round(node.y + node.height),
        },
      },
    ];
    for (const candidate of sides) {
      if (!best || candidate.distance < best.distance) {
        best = { node, ...candidate };
      }
    }
  }
  return best ? { nodeId: best.node.id, side: best.side, point: best.point } : null;
}

/**
 * 自动排列选中的节点：按行 / 按列 / 按网格。
 * 保持选区包围盒的起点不跳走；行内按纵向中心对齐、列内按横向中心对齐，
 * 网格按视觉阅读顺序（先分行、行内再按 x）重排，单元内居中。
 * 选中不足 2 个时返回 null（不产生改动）。
 */
export function arrangePatches(
  picked: BoardNodeDTO[],
  mode: BoardArrangeMode,
): { id: string; x: number; y: number }[] | null {
  if (picked.length < 2) return null;
  const minX = Math.min(...picked.map((n) => n.x));
  const maxX = Math.max(...picked.map((n) => n.x + n.width));
  const minY = Math.min(...picked.map((n) => n.y));
  const maxY = Math.max(...picked.map((n) => n.y + n.height));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  if (mode === "row") {
    const sorted = [...picked].sort((a, b) => a.x - b.x || a.y - b.y);
    let cursor = minX;
    return sorted.map((node) => {
      const x = Math.round(cursor);
      const y = Math.round(centerY - node.height / 2);
      cursor += node.width + ARRANGE_GAP;
      return { id: node.id, x, y };
    });
  }

  if (mode === "column") {
    const sorted = [...picked].sort((a, b) => a.y - b.y || a.x - b.x);
    let cursor = minY;
    return sorted.map((node) => {
      const x = Math.round(centerX - node.width / 2);
      const y = Math.round(cursor);
      cursor += node.height + ARRANGE_GAP;
      return { id: node.id, x, y };
    });
  }

  // 网格：先按纵坐标聚成视觉行，行内按 x 排序，再逐行铺成近方形网格。
  const byY = [...picked].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: BoardNodeDTO[][] = [];
  let rowTop = 0;
  for (const node of byY) {
    const current = rows[rows.length - 1];
    if (!current || Math.abs(node.y - rowTop) > ARRANGE_ROW_TOLERANCE) {
      rows.push([node]);
      rowTop = node.y;
    } else {
      current.push(node);
    }
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);
  const ordered = rows.flat();
  const columns = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  const cellWidth = Math.max(...picked.map((n) => n.width));
  const cellHeight = Math.max(...picked.map((n) => n.height));

  return ordered.map((node, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const x =
      minX +
      col * (cellWidth + ARRANGE_GAP) +
      (cellWidth - node.width) / 2;
    const y =
      minY +
      row * (cellHeight + ARRANGE_GAP) +
      (cellHeight - node.height) / 2;
    return { id: node.id, x: Math.round(x), y: Math.round(y) };
  });
}

export function clampSize(width: number, height: number): {
  width: number;
  height: number;
} {
  return {
    width: Math.max(40, Math.round(width)),
    height: Math.max(32, Math.round(height)),
  };
}
