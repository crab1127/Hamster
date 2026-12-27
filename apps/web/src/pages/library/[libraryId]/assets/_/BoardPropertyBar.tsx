import { translate } from "@/i18n";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpToLine,
  Columns3,
  Grid3x3,
  Lock,
  Rows3,
  Trash2,
  Unlock,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import type { BoardEdgeDTO, BoardNodeDTO } from "@/api/types";
import {
  BOARD_COLORS,
  type BoardSelection,
  type BoardShapeKind,
} from "./boardUtils";

export type BoardAlignMode =
  | "left"
  | "center-x"
  | "right"
  | "top"
  | "center-y"
  | "bottom"
  | "distribute-x"
  | "distribute-y"
  | "arrange-row"
  | "arrange-column"
  | "arrange-grid";

interface BoardPropertyBarProps {
  selection: BoardSelection;
  nodes: BoardNodeDTO[];
  edges: BoardEdgeDTO[];
  readOnly: boolean;
  onPatchNodes: (ids: string[], patch: Partial<BoardNodeDTO>) => void;
  onPatchEdges: (ids: string[], patch: Partial<BoardEdgeDTO>) => void;
  onAlign: (mode: BoardAlignMode, ids: string[]) => void;
  onZOrder: (ids: string[], direction: "front" | "back") => void;
  onFollowEdge?: (edgeId: string) => void;
  onConvertText?: (nodeId: string) => void;
  onDelete: () => void;
}

const ALIGN_BUTTONS: {
  mode: BoardAlignMode;
  label: string;
  minCount: number;
  Icon: typeof AlignStartHorizontal;
}[] = [
  { mode: "left", label: "左对齐", minCount: 2, Icon: AlignStartVertical },
  { mode: "center-x", label: "水平居中", minCount: 2, Icon: AlignCenterVertical },
  { mode: "right", label: "右对齐", minCount: 2, Icon: AlignEndVertical },
  { mode: "top", label: "顶对齐", minCount: 2, Icon: AlignStartHorizontal },
  { mode: "center-y", label: "垂直居中", minCount: 2, Icon: AlignCenterHorizontal },
  { mode: "bottom", label: "底对齐", minCount: 2, Icon: AlignEndHorizontal },
  { mode: "distribute-x", label: "横向分布", minCount: 3, Icon: ArrowLeftRight },
  { mode: "distribute-y", label: "纵向分布", minCount: 3, Icon: ArrowUpDown },
  { mode: "arrange-row", label: "按行排列", minCount: 2, Icon: Rows3 },
  { mode: "arrange-column", label: "按列排列", minCount: 2, Icon: Columns3 },
  { mode: "arrange-grid", label: "按网格排列", minCount: 2, Icon: Grid3x3 },
];

/** 选中元素后浮现的属性条：颜色、样式、对齐、层级、删除。 */
export function BoardPropertyBar({
  selection,
  nodes,
  edges,
  readOnly,
  onPatchNodes,
  onPatchEdges,
  onAlign,
  onZOrder,
  onFollowEdge,
  onConvertText,
  onDelete,
}: BoardPropertyBarProps) {
  const selectedNodes = nodes.filter((node) => selection.nodeIds.includes(node.id));
  const selectedEdges = edges.filter((edge) => selection.edgeIds.includes(edge.id));
  if (selectedNodes.length === 0 && selectedEdges.length === 0) return null;

  const nodeIds = selectedNodes.map((n) => n.id);
  const edgeIds = selectedEdges.map((e) => e.id);
  const firstNode = selectedNodes[0];
  const firstEdge = selectedEdges[0];
  const allLocked = selectedNodes.length > 0 && selectedNodes.every((n) => n.locked);

  return (
    <div
      role="toolbar"
      aria-label={translate("画布属性")}
      className="flex max-w-[min(760px,calc(100vw-32px))] flex-wrap items-center gap-1 rounded-xl border border-border/80 bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur"
    >
      {/* 调色板：节点与连线共用 JSON Canvas 的 6 色键 */}
      {!readOnly && (
        <div className="flex items-center gap-0.5 border-r border-border pr-1.5">
          {BOARD_COLORS.map(({ key, label }) => (
            <button
              key={key || "default"}
              type="button"
              aria-label={translate(label)}
              title={translate(label)}
              onClick={() => {
                if (nodeIds.length) onPatchNodes(nodeIds, { color: key || undefined });
                if (edgeIds.length) onPatchEdges(edgeIds, { color: key || undefined });
              }}
              className="flex size-5 items-center justify-center rounded border border-border/80 text-[10px]"
              style={
                key
                  ? { backgroundColor: `${key === "1" ? "#e05a5a" : key === "2" ? "#e08b3c" : key === "3" ? "#cfb23f" : key === "4" ? "#4fa36b" : key === "5" ? "#469bb5" : "#9872c4"}33` }
                  : undefined
              }
            >
              {key === "" ? "×" : ""}
            </button>
          ))}
        </div>
      )}

      {/* 形状形态 */}
      {!readOnly && selectedNodes.some((n) => n.type === "shape") && (
        <div className="flex items-center gap-0.5 border-r border-border pr-1.5">
          {(["rect", "ellipse", "diamond"] as BoardShapeKind[]).map((kind) => (
            <Button
              key={kind}
              variant={firstNode?.shape_kind === kind ? "secondary" : "ghost"}
              size="sm"
              className="h-6 px-1.5 text-[10px]"
              onClick={() =>
                onPatchNodes(
                  nodeIds.filter((id) =>
                    selectedNodes.some((n) => n.id === id && n.type === "shape"),
                  ),
                  { shape_kind: kind },
                )
              }
            >
              {translate(kind === "rect" ? "矩形" : kind === "ellipse" ? "椭圆" : "菱形")}
            </Button>
          ))}
        </div>
      )}

      {/* 文本外观 */}
      {!readOnly && selectedNodes.some((n) => n.type === "text") && (
        <div className="flex items-center gap-0.5 border-r border-border pr-1.5">
          {(
            [
              ["card", "卡片"],
              ["note", "便签"],
              ["plain", "浮字"],
            ] as const
          ).map(([variant, label]) => (
            <Button
              key={variant}
              variant={(firstNode?.variant ?? "card") === variant ? "secondary" : "ghost"}
              size="sm"
              className="h-6 px-1.5 text-[10px]"
              onClick={() =>
                onPatchNodes(
                  nodeIds.filter((id) =>
                    selectedNodes.some((n) => n.id === id && n.type === "text"),
                  ),
                  { variant },
                )
              }
            >
              {translate(label)}
            </Button>
          ))}
        </div>
      )}

      {/* 连线属性：线型 / 箭头方向 / 线宽 / 标签 */}
      {!readOnly && selectedEdges.length > 0 && (
        <div className="flex items-center gap-1 border-r border-border pr-1.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10px]"
            title={translate("切换直线 / 折线")}
            onClick={() =>
              onPatchEdges(edgeIds, {
                style: firstEdge?.style === "straight" ? "smoothstep" : "straight",
              })
            }
          >
            {firstEdge?.style === "straight"
              ? translate("直线")
              : translate("折线")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10px]"
            title={translate("切换无箭头 / 单向 / 双向")}
            onClick={() => {
              const current = firstEdge?.to_end ?? "arrow";
              if (current === "arrow" && firstEdge?.from_end !== "arrow") {
                onPatchEdges(edgeIds, { from_end: "arrow", to_end: "arrow" });
              } else if (firstEdge?.from_end === "arrow") {
                onPatchEdges(edgeIds, { from_end: "none", to_end: "none" });
              } else {
                onPatchEdges(edgeIds, { from_end: "none", to_end: "arrow" });
              }
            }}
          >
            {firstEdge?.from_end === "arrow"
              ? translate("双向")
              : (firstEdge?.to_end ?? "arrow") === "arrow"
                ? translate("单向")
                : translate("无箭头")}
          </Button>
          <input
            type="number"
            min={1}
            max={8}
            step={0.5}
            aria-label={translate("线宽")}
            title={translate("线宽")}
            value={firstEdge?.stroke_width ?? 1.5}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value) && value >= 1 && value <= 8) {
                onPatchEdges(edgeIds, { stroke_width: value });
              }
            }}
            className="h-6 w-12 rounded border border-input bg-background px-1 text-[10px]"
          />
          <input
            type="text"
            aria-label={translate("关联说明")}
            title={translate("双击连线编辑说明")}
            placeholder={translate("关联说明")}
            value={firstEdge?.label ?? ""}
            onChange={(event) => onPatchEdges(edgeIds, { label: event.target.value || undefined })}
            className="h-6 w-28 rounded border border-input bg-background px-1.5 text-[10px]"
          />
        </div>
      )}

      {/* 多选对齐与分布 */}
      {!readOnly && selectedNodes.length >= 2 && (
        <div className="flex items-center gap-0.5 border-r border-border pr-1.5">
          {ALIGN_BUTTONS.filter(
            (item) => selectedNodes.length >= item.minCount,
          ).map(({ mode, label, Icon }) => (
            <Button
              key={mode}
              variant="ghost"
              size="icon-sm"
              aria-label={translate(label)}
              title={translate(label)}
              onClick={() => onAlign(mode, nodeIds)}
            >
              <Icon className="size-3.5" aria-hidden />
            </Button>
          ))}
        </div>
      )}

      {/* 层级与锁定 */}
      {!readOnly && selectedNodes.length > 0 && (
        <div className="flex items-center gap-0.5 border-r border-border pr-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("置顶")}
            title={translate("置顶")}
            onClick={() => onZOrder(nodeIds, "front")}
          >
            <ArrowUpToLine className="size-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("置底")}
            title={translate("置底")}
            onClick={() => onZOrder(nodeIds, "back")}
          >
            <ArrowDownToLine className="size-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate(allLocked ? "解锁" : "锁定")}
            title={translate(allLocked ? "解锁" : "锁定")}
            onClick={() => onPatchNodes(nodeIds, { locked: !allLocked })}
          >
            {allLocked ? (
              <Lock className="size-3.5" aria-hidden />
            ) : (
              <Unlock className="size-3.5" aria-hidden />
            )}
          </Button>
        </div>
      )}

      {/* 跟随连线：跳到目标节点；文本卡转为库内素材 */}
      {selectedEdges.length === 1 && firstEdge?.target_node_id && onFollowEdge && (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-[10px]"
          onClick={() => onFollowEdge(firstEdge.id)}
        >
          {translate("跟随连接")}
        </Button>
      )}
      {selectedNodes.length === 1 &&
        firstNode?.type === "text" &&
        (firstNode.text ?? "").trim() &&
        onConvertText && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10px]"
            onClick={() => onConvertText(firstNode.id)}
          >
            {translate("转为素材")}
          </Button>
        )}

      {!readOnly && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive"
          aria-label={translate("删除选中")}
          title={translate("删除选中")}
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}
