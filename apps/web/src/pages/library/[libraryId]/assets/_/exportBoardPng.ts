import { assetsApi } from "@/api/assets";
import type { BoardEdgeDTO, BoardNodeDTO, BoardPoint } from "@/api/types";
import { resolveBoardColor } from "./boardUtils";

interface ExportOptions {
  nodes: BoardNodeDTO[];
  edges: BoardEdgeDTO[];
  baseUrl?: string;
  boardName: string;
  scale?: number;
  /** 隐私模式：隐藏所有文字，只留图像与图形。 */
  privacy?: boolean;
}

const PADDING = 60;

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

function parseColor(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  if (value.startsWith("#") || value.startsWith("rgb")) return value;
  return resolveBoardColor(value).stroke ?? fallback;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  from: BoardPoint,
  to: BoardPoint,
  color: string,
) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const size = 10;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - size * Math.cos(angle - Math.PI / 6),
    to.y - size * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    to.x - size * Math.cos(angle + Math.PI / 6),
    to.y - size * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function anchorPoint(
  node: BoardNodeDTO,
  side: string | null | undefined,
): BoardPoint {
  switch (side) {
    case "top":
      return { x: node.x + node.width / 2, y: node.y };
    case "bottom":
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case "left":
      return { x: node.x, y: node.y + node.height / 2 };
    default:
      return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

function edgeEndpoints(
  edge: BoardEdgeDTO,
  nodeById: Map<string, BoardNodeDTO>,
): { from: BoardPoint; to: BoardPoint } | null {
  const fromNode = edge.source_node_id ? nodeById.get(edge.source_node_id) : undefined;
  const toNode = edge.target_node_id ? nodeById.get(edge.target_node_id) : undefined;
  if (edge.source_node_id && !fromNode) return null;
  if (edge.target_node_id && !toNode) return null;
  const from = fromNode
    ? anchorPoint(fromNode, edge.from_side)
    : (edge.from_point ?? { x: 0, y: 0 });
  const to = toNode
    ? anchorPoint(toNode, edge.to_side)
    : (edge.to_point ?? { x: 0, y: 0 });
  return { from, to };
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const char of paragraph) {
      const candidate = line + char;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        lines.push(line);
        line = char;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  maxHeight: number,
  fontSize = 12,
) {
  ctx.save();
  ctx.font = `${fontSize}px sans-serif`;
  ctx.fillStyle = "var(--foreground, #1f2937)";
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--foreground").trim() || "#1f2937";
  const lines = wrapText(ctx, text, Math.max(20, maxWidth - 16));
  const lineHeight = fontSize * 1.45;
  const shown = lines.slice(0, Math.max(1, Math.floor((maxHeight - 8) / lineHeight)));
  shown.forEach((line, index) => {
    ctx.fillText(line, x + 8, y + 8 + fontSize + index * lineHeight);
  });
  ctx.restore();
}

/** 纯 Canvas 2D 导出 PNG，不引入额外图片库；隐私模式隐藏文字。 */
export async function exportBoardPng({
  nodes,
  edges,
  baseUrl,
  boardName,
  scale = 2,
  privacy = false,
}: ExportOptions): Promise<void> {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const points: BoardPoint[] = [];
  for (const node of nodes) {
    points.push({ x: node.x, y: node.y });
    points.push({ x: node.x + node.width, y: node.y + node.height });
  }
  for (const edge of edges) {
    const ends = edgeEndpoints(edge, nodeById);
    if (ends) points.push(ends.from, ends.to);
  }
  if (points.length === 0) return;

  const minX = Math.min(...points.map((p) => p.x)) - PADDING;
  const minY = Math.min(...points.map((p) => p.y)) - PADDING;
  const maxX = Math.max(...points.map((p) => p.x)) + PADDING;
  const maxY = Math.max(...points.map((p) => p.y)) + PADDING;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);

  const styles = getComputedStyle(document.body);
  const bg = styles.getPropertyValue("--background").trim() || "#ffffff";
  const card = styles.getPropertyValue("--card").trim() || "#ffffff";
  const border = styles.getPropertyValue("--border").trim() || "#d1d5db";
  const muted = styles.getPropertyValue("--muted-foreground").trim() || "#6b7280";
  ctx.fillStyle = bg;
  ctx.fillRect(minX, minY, width, height);

  // 先画连线
  for (const edge of edges) {
    const ends = edgeEndpoints(edge, nodeById);
    if (!ends) continue;
    const color = parseColor(edge.color, muted);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = edge.stroke_width ?? 1.5;
    ctx.beginPath();
    ctx.moveTo(ends.from.x, ends.from.y);
    if (edge.style === "straight" || edge.kind === "arrow") {
      ctx.lineTo(ends.to.x, ends.to.y);
    } else {
      const midX = (ends.from.x + ends.to.x) / 2;
      ctx.lineTo(midX, ends.from.y);
      ctx.lineTo(midX, ends.to.y);
      ctx.lineTo(ends.to.x, ends.to.y);
    }
    ctx.stroke();
    if ((edge.to_end ?? "arrow") !== "none") {
      drawArrowHead(ctx, ends.from, ends.to, color);
    }
    if (edge.from_end === "arrow") {
      drawArrowHead(ctx, ends.to, ends.from, color);
    }
    if (!privacy && edge.label) {
      const midX = (ends.from.x + ends.to.x) / 2;
      const midY = (ends.from.y + ends.to.y) / 2;
      ctx.font = "10px sans-serif";
      const labelWidth = ctx.measureText(edge.label).width + 10;
      ctx.fillStyle = bg;
      ctx.fillRect(midX - labelWidth / 2, midY - 9, labelWidth, 18);
      drawLabel(ctx, edge.label, midX - labelWidth / 2, midY - 9, labelWidth, 18, 10);
    }
    ctx.restore();
  }

  // 预加载所有缩略图
  const thumbnails = new Map<string, HTMLImageElement | null>();
  if (baseUrl) {
    await Promise.all(
      nodes
        .filter((node) => node.asset?.has_thumbnail && node.asset?.id)
        .map(async (node) => {
          const id = node.asset!.id;
          thumbnails.set(id, await loadImage(assetsApi.thumbnailUrl(baseUrl, id, "medium")));
        }),
    );
  }

  // 再画节点：group 沉底，其余按 z 升序
  const sorted = [...nodes].sort((a, b) =>
    a.type === "group" && b.type !== "group"
      ? -1
      : a.type !== "group" && b.type === "group"
        ? 1
        : a.z - b.z,
  );
  for (const node of sorted) {
    const { stroke, fill } = resolveBoardColor(node.color);
    ctx.save();
    if (node.type === "group") {
      ctx.strokeStyle = stroke ?? border;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeRect(node.x, node.y, node.width, node.height);
      ctx.setLineDash([]);
      if (!privacy && node.text) drawLabel(ctx, node.text, node.x, node.y, node.width, 24, 11);
    } else if (node.type === "shape") {
      const line = node.stroke ?? stroke ?? border;
      const area = node.fill ?? fill ?? "transparent";
      ctx.strokeStyle = line;
      ctx.lineWidth = node.stroke_width ?? 2;
      ctx.fillStyle = area;
      ctx.beginPath();
      const kind = node.shape_kind ?? "rect";
      if (kind === "ellipse") {
        ctx.ellipse(
          node.x + node.width / 2,
          node.y + node.height / 2,
          node.width / 2,
          node.height / 2,
          0,
          0,
          Math.PI * 2,
        );
      } else if (kind === "diamond") {
        ctx.moveTo(node.x + node.width / 2, node.y);
        ctx.lineTo(node.x + node.width, node.y + node.height / 2);
        ctx.lineTo(node.x + node.width / 2, node.y + node.height);
        ctx.lineTo(node.x, node.y + node.height / 2);
        ctx.closePath();
      } else {
        ctx.rect(node.x, node.y, node.width, node.height);
      }
      ctx.fill();
      ctx.stroke();
      if (!privacy && node.text) {
        drawLabel(ctx, node.text, node.x, node.y, node.width, node.height, 12);
      }
    } else if (node.type === "text") {
      if (node.variant !== "plain") {
        ctx.fillStyle = node.variant === "note" ? (fill ?? "#fef9c3") : card;
        ctx.strokeStyle = stroke ?? border;
        ctx.lineWidth = 1;
        ctx.fillRect(node.x, node.y, node.width, node.height);
        ctx.strokeRect(node.x, node.y, node.width, node.height);
      }
      if (!privacy && node.text) {
        drawLabel(ctx, node.text, node.x, node.y, node.width, node.height, 12);
      }
    } else {
      // file / link 节点：缩略图 + 文件名
      ctx.fillStyle = card;
      ctx.strokeStyle = stroke ?? border;
      ctx.lineWidth = 1;
      ctx.fillRect(node.x, node.y, node.width, node.height);
      ctx.strokeRect(node.x, node.y, node.width, node.height);
      const footer = 24;
      const image = node.asset ? thumbnails.get(node.asset.id) : undefined;
      if (image) {
        const boxHeight = node.height - footer;
        const ratio = Math.min(node.width / image.width, boxHeight / image.height);
        const drawW = image.width * ratio;
        const drawH = image.height * ratio;
        ctx.drawImage(
          image,
          node.x + (node.width - drawW) / 2,
          node.y + (boxHeight - drawH) / 2,
          drawW,
          drawH,
        );
      }
      if (!privacy && node.asset?.file_name) {
        ctx.fillStyle = card;
        ctx.fillRect(node.x, node.y + node.height - footer, node.width, footer);
        ctx.strokeStyle = border;
        ctx.beginPath();
        ctx.moveTo(node.x, node.y + node.height - footer);
        ctx.lineTo(node.x + node.width, node.y + node.height - footer);
        ctx.stroke();
        drawLabel(
          ctx,
          node.asset.file_name,
          node.x,
          node.y + node.height - footer,
          node.width,
          footer,
          11,
        );
      }
    }
    ctx.restore();
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${boardName.replace(/[\\/:*?"<>|]/g, "_")}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
