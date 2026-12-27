import { translate } from "@/i18n";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Background,
  BaseEdge,
  ConnectionMode,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getSmoothStepPath,
  getStraightPath,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { File, Globe2, Image as ImageIcon } from "lucide-react";
import { assetsApi } from "@/api/assets";
import { FileIcon } from "@/components/FileIcon";
import type {
  BoardEdgeDTO,
  BoardEdgeSide,
  BoardNodeDTO,
  BoardPoint,
} from "@/api/types";
import {
  clampSize,
  defaultSize,
  resolveBoardColor,
  type BoardShapeKind,
  type BoardTool,
} from "./boardUtils";
import { HDM_ASSET_IDS_MIME, parseAssetIdsTransfer } from "./virtualFolderTree";

/** 自由箭头端点在 ReactFlow 里的虚拟节点前缀，不持久化。 */
const ANCHOR_PREFIX = "__hdm_anchor_";
const ANCHOR_RADIUS = 6;

function anchorId(edgeId: string, end: "from" | "to"): string {
  return `${ANCHOR_PREFIX}${edgeId}_${end}`;
}

function parseAnchorId(id: string): { edgeId: string; end: "from" | "to" } | null {
  if (!id.startsWith(ANCHOR_PREFIX)) return null;
  const rest = id.slice(ANCHOR_PREFIX.length);
  if (rest.endsWith("_from")) {
    return { edgeId: rest.slice(0, -5), end: "from" };
  }
  if (rest.endsWith("_to")) {
    return { edgeId: rest.slice(0, -3), end: "to" };
  }
  return null;
}

interface CanvasNodeData extends Record<string, unknown> {
  node?: BoardNodeDTO;
  baseUrl?: string;
  /** 刚双击新建的卡片：挂载后直接进编辑态，省掉「再点一次」。 */
  autoEdit?: boolean;
  readOnly?: boolean;
  anchor?: { edgeId: string; end: "from" | "to" };
  /** 对应连线被选中时端点圆点常显；否则仅悬停显示。 */
  anchorActive?: boolean;
  onCommitText: (nodeId: string, text: string) => void;
  onResize: (nodeId: string, width: number, height: number) => void;
  onMoveAnchor: (edgeId: string, end: "from" | "to", point: BoardPoint) => void;
  /** 双击节点打开放大弹窗；读屏/只读模式下也可用。 */
  onOpenPreview: (nodeId: string) => void;
}

interface CanvasEdgeData extends Record<string, unknown> {
  edge: BoardEdgeDTO;
  onCommitLabel?: (edgeId: string, label: string | undefined) => void;
  isReadOnly?: () => boolean;
}

type CanvasNode = Node<CanvasNodeData>;
type CanvasEdge = Edge<CanvasEdgeData, "board">;

/** 四边锚点：handle id 就是 JSON Canvas 的 `from_side` / `to_side` 取值。 */
const SIDES: { side: BoardEdgeSide; position: Position }[] = [
  { side: "top", position: Position.Top },
  { side: "right", position: Position.Right },
  { side: "bottom", position: Position.Bottom },
  { side: "left", position: Position.Left },
];

/** 鼠标悬停才显形，避免节点四周挂满小圆点。 */
function SideHandles({ visible }: { visible?: boolean }) {
  return (
    <>
      {SIDES.map(({ side, position }) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={position}
          className={
            "!size-2.5 !border-2 !border-background !bg-primary transition-opacity " +
            (visible ? "opacity-100" : "opacity-0 group-hover:opacity-100")
          }
        />
      ))}
    </>
  );
}

function Resizer({
  selected,
  nodeId,
  onResize,
  minWidth,
  minHeight,
}: {
  selected: boolean;
  nodeId: string;
  onResize: (nodeId: string, width: number, height: number) => void;
  minWidth: number;
  minHeight: number;
}) {
  return (
    <NodeResizer
      minWidth={minWidth}
      minHeight={minHeight}
      isVisible={selected}
      onResizeEnd={(_event, params) =>
        onResize(nodeId, Math.round(params.width), Math.round(params.height))
      }
      lineClassName="!border-primary"
      handleClassName="!size-2 !border-2 !border-background !bg-primary"
    />
  );
}

/** 节点外壳：统一描边 / 最小高度，四种类型共用。 */
function NodeShell({
  selected,
  color,
  variant,
  onDoubleClick,
  children,
}: {
  selected: boolean;
  color?: string | null;
  variant?: string | null;
  onDoubleClick?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const { stroke, fill } = resolveBoardColor(color);
  const isNote = variant === "note";
  const isPlain = variant === "plain";
  return (
    <div
      onDoubleClick={onDoubleClick}
      className={
        "group flex h-full w-full flex-col overflow-hidden transition-colors " +
        (isPlain
          ? "bg-transparent"
          : isNote
            ? "rounded-lg border shadow-sm"
            : "rounded-xl border bg-card shadow-sm") +
        (selected ? " ring-2 ring-primary/25 " : " ") +
        (selected || color
          ? "!border-[var(--board-stroke)]"
          : "border-border")
      }
      style={
        stroke
          ? ({
              "--board-stroke": stroke,
              borderColor: stroke,
              backgroundColor: isNote ? fill : undefined,
            } as React.CSSProperties)
          : undefined
      }
    >
      {children}
    </div>
  );
}

function fileGlyph(kind: string) {
  const className = "size-7 text-muted-foreground";
  if (kind === "link") {
    return <Globe2 className={className} aria-hidden />;
  }
  if (kind === "text") {
    return <File className={className} aria-hidden />;
  }
  return <ImageIcon className={className} aria-hidden />;
}

/** 链接节点只显示域名，完整地址放进 title 与放大弹窗。 */
function displayHost(url?: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** text 节点：双击进入编辑，失焦或 Ctrl/Cmd+Enter 保存，Esc 取消。 */
function TextCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const node = data.node;
  const initial = node?.text ?? "";
  const variant = node?.variant ?? "card";
  // 本地持有正文：提交后不依赖服务端回读，避免输入过程被查询结果打断。
  const [text, setText] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(Boolean(data.autoEdit));

  // 撤销/重做改了正文时同步本地态；编辑中不被外部值打断。
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    if (!editing) {
      setText(initial);
      setDraft(initial);
    }
  }

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next === text) return;
    setText(next);
    data.onCommitText(id, next);
  };

  const minWidth = variant === "plain" ? 80 : 140;
  const minHeight = variant === "plain" ? 32 : 72;

  return (
    <>
      {!data.readOnly && !node?.locked && (
        <Resizer
          selected={selected && !editing}
          nodeId={id}
          onResize={data.onResize}
          minWidth={minWidth}
          minHeight={minHeight}
        />
      )}
      <NodeShell
        selected={selected}
        color={node?.color}
        variant={variant}
        onDoubleClick={(event) => {
          if (editing) return;
          event.stopPropagation();
          data.onOpenPreview(id);
        }}
      >
        <SideHandles />
        {editing ? (
          <textarea
            autoFocus
            value={draft}
            placeholder={translate("写点什么…")}
            aria-label={translate("节点内容")}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setEditing(false);
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                commit();
              }
            }}
            className="h-full w-full resize-none bg-transparent px-2.5 py-2 text-[12px] leading-5 outline-none"
          />
        ) : (
          <div
            className={
              "h-full w-full overflow-hidden whitespace-pre-wrap break-words text-[12px] leading-5 " +
              (variant === "plain"
                ? "cursor-pointer p-0.5"
                : "cursor-pointer px-2.5 py-2") +
              (variant === "note" ? " font-medium" : "")
            }
          >
            {text || (
              <span className="pointer-events-none select-none text-muted-foreground/60 opacity-0 transition-opacity group-hover:opacity-100">
                {translate("双击放大预览")}
              </span>
            )}
          </div>
        )}
      </NodeShell>
    </>
  );
}

/** file 节点：素材缩略图 + 文件名。 */
function FileCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const asset = data.node?.asset;
  const [broken, setBroken] = useState(false);
  const showThumbnail = Boolean(
    data.baseUrl && asset?.has_thumbnail && !broken,
  );

  return (
    <>
      {!data.readOnly && !data.node?.locked && (
        <Resizer
          selected={selected}
          nodeId={id}
          onResize={data.onResize}
          minWidth={120}
          minHeight={88}
        />
      )}
      <NodeShell
        selected={selected}
        color={data.node?.color}
        onDoubleClick={(event) => {
          event.stopPropagation();
          data.onOpenPreview(id);
        }}
      >
        <SideHandles />
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/60">
          {showThumbnail && asset ? (
            <img
              src={assetsApi.thumbnailUrl(data.baseUrl as string, asset.id, "small")}
              alt=""
              draggable={false}
              className="h-full w-full object-cover"
              onError={() => setBroken(true)}
            />
          ) : asset && (asset.kind ?? "file") === "file" ? (
            <FileIcon asset={asset} className="size-9" />
          ) : (
            fileGlyph(asset?.kind ?? "file")
          )}
        </div>
        <div
          className="shrink-0 truncate border-t border-border/60 px-2.5 py-1.5 text-[11px] leading-4"
          title={asset?.file_name}
        >
          {asset?.file_name ?? translate("素材已删除")}
        </div>
      </NodeShell>
    </>
  );
}

/** link 节点：链接素材，显示标题与域名。 */
function LinkCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const asset = data.node?.asset;
  return (
    <>
      {!data.readOnly && !data.node?.locked && (
        <Resizer
          selected={selected}
          nodeId={id}
          onResize={data.onResize}
          minWidth={140}
          minHeight={72}
        />
      )}
      <NodeShell
        selected={selected}
        color={data.node?.color}
        onDoubleClick={(event) => {
          event.stopPropagation();
          data.onOpenPreview(id);
        }}
      >
        <SideHandles />
        <div className="flex min-h-0 flex-1 flex-col justify-center gap-1 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span
              className="truncate text-[11px] font-medium"
              title={asset?.file_name}
            >
              {asset?.file_name ?? translate("链接已删除")}
            </span>
          </div>
          <span
            className="truncate text-[10px] text-muted-foreground"
            title={asset?.source_url}
          >
            {displayHost(asset?.source_url)}
          </span>
        </div>
      </NodeShell>
    </>
  );
}

/** group 节点：虚线分组框，`text` 当标签；双击打开放大弹窗改标签。 */
function GroupCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const { stroke, fill } = resolveBoardColor(data.node?.color);
  const label = data.node?.text?.trim();
  return (
    <>
      {!data.readOnly && !data.node?.locked && (
        <Resizer
          selected={selected}
          nodeId={id}
          onResize={data.onResize}
          minWidth={180}
          minHeight={120}
        />
      )}
      <div
        className={
          "group flex h-full w-full flex-col rounded-xl border-2 border-dashed px-2 py-1 transition-colors " +
          (selected
            ? "border-primary/70"
            : "border-border hover:border-primary/40")
        }
        style={
          stroke
            ? { borderColor: stroke, backgroundColor: fill }
            : { backgroundColor: "color-mix(in srgb, var(--color-primary) 3%, transparent)" }
        }
        onDoubleClick={(event) => {
          event.stopPropagation();
          data.onOpenPreview(id);
        }}
      >
        {label ? (
          <span className="truncate text-[11px] font-medium text-muted-foreground">
            {label}
          </span>
        ) : (
          <span className="pointer-events-none select-none text-[11px] text-muted-foreground/60 opacity-0 transition-opacity group-hover:opacity-100">
            {translate("双击编辑分组名称")}
          </span>
        )}
      </div>
    </>
  );
}

/** shape 节点：矩形 / 椭圆 / 菱形标注图形；双击打开放大弹窗写居中文字。 */
function ShapeCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const node = data.node;
  const kind: BoardShapeKind =
    (node?.shape_kind as BoardShapeKind | undefined) ?? "rect";
  const palette = resolveBoardColor(node?.color);
  const fill = node?.fill ?? palette.fill ?? "transparent";
  const stroke = node?.stroke ?? palette.stroke ?? "var(--color-foreground)";
  const strokeWidth = node?.stroke_width ?? 2;
  const text = node?.text?.trim() ?? "";

  return (
    <>
      {!data.readOnly && !node?.locked && (
        <Resizer
          selected={selected}
          nodeId={id}
          onResize={data.onResize}
          minWidth={60}
          minHeight={40}
        />
      )}
      <SideHandles />
      <div
        className="group relative h-full w-full cursor-pointer"
        onDoubleClick={(event) => {
          event.stopPropagation();
          data.onOpenPreview(id);
        }}
      >
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full overflow-visible"
        >
          {kind === "ellipse" ? (
            <ellipse
              cx="50"
              cy="50"
              rx="49"
              ry="49"
              fill={fill}
              stroke={selected ? "var(--color-primary)" : stroke}
              strokeWidth={strokeWidth}
              vectorEffect="non-scaling-stroke"
            />
          ) : kind === "diamond" ? (
            <polygon
              points="50,1 99,50 50,99 1,50"
              fill={fill}
              stroke={selected ? "var(--color-primary)" : stroke}
              strokeWidth={strokeWidth}
              vectorEffect="non-scaling-stroke"
            />
          ) : (
            <rect
              x="1"
              y="1"
              width="98"
              height="98"
              rx="6"
              fill={fill}
              stroke={selected ? "var(--color-primary)" : stroke}
              strokeWidth={strokeWidth}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {text ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-2 text-center text-[12px] font-medium text-foreground">
            {text}
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-2 text-center text-[11px] text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/70">
            {translate("双击放大预览")}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * 自由箭头端点：轻量可拖圆点，位置不入库（随 edge 的 from_point/to_point 存）。
 * 必须挂 invisible 的 source/target Handle：React Flow 找不到 handle 时会整条边不渲染。
 */
function FreeAnchorNode({ data }: NodeProps<CanvasNode>) {
  const handleStyle: React.CSSProperties = {
    left: "50%",
    top: "50%",
    transform: "translate(-50%, -50%)",
    width: 1,
    height: 1,
    minWidth: 0,
    minHeight: 0,
    border: "none",
    opacity: 0,
    pointerEvents: "none",
  };
  return (
    <div
      className={
        "relative flex size-3 items-center justify-center rounded-full border-2 border-background bg-primary shadow-sm transition-opacity " +
        (data.anchorActive ? "opacity-100" : "opacity-0 hover:opacity-100")
      }
      title={translate("拖动调整箭头端点")}
    >
      <Handle
        type="source"
        position={Position.Top}
        isConnectable={false}
        style={handleStyle}
      />
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={false}
        style={handleStyle}
      />
      {data.anchor && <span className="sr-only">{data.anchor.end}</span>}
    </div>
  );
}

/** 画形状时的实时预览框，走 ReactFlow 坐标系，缩放平移都对齐。 */
function DraftShapeNode({ selected }: NodeProps<CanvasNode>) {
  return (
    <div
      className={
        "h-full w-full rounded-md border-2 border-dashed bg-primary/10 " +
        (selected ? "border-primary" : "border-primary/80")
      }
    />
  );
}

/** 必须模块级定义：渲染期现造组件会让 React Flow 每次重挂节点。 */
const nodeTypes = {
  text: TextCanvasNode,
  file: FileCanvasNode,
  link: LinkCanvasNode,
  group: GroupCanvasNode,
  shape: ShapeCanvasNode,
  [ANCHOR_PREFIX + "anchor"]: FreeAnchorNode,
  "draft-shape": DraftShapeNode,
};

/** 连线：支持节点间有向连线与自由箭头，共用颜色 / 线宽 / 标签。 */
function BoardEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
  markerEnd,
  markerStart,
}: EdgeProps<CanvasEdge>) {
  const edge = data?.edge;
  const canEdit = Boolean(data?.onCommitLabel) && !data?.isReadOnly?.();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(edge?.label ?? "");
  const cancelRef = useRef(false);
  const straight = edge?.style === "straight";
  const [path, labelX, labelY] = straight
    ? getStraightPath({ sourceX, sourceY, targetX, targetY })
    : getSmoothStepPath({
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
        borderRadius: 8,
      });
  const { stroke } = resolveBoardColor(edge?.color);
  const width = edge?.stroke_width ?? 1.5;
  const color = stroke ?? (selected ? "var(--color-primary)" : "var(--color-muted-foreground)");

  const startEdit = () => {
    if (!canEdit) return;
    cancelRef.current = false;
    setDraft(edge?.label ?? "");
    setEditing(true);
  };

  const commit = () => {
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    setEditing(false);
    const next = draft.trim();
    if (next === (edge?.label ?? "")) return;
    data?.onCommitLabel?.(id, next || undefined);
  };

  const cancel = () => {
    cancelRef.current = true;
    setEditing(false);
    setDraft(edge?.label ?? "");
  };

  const labelStyle: React.CSSProperties = {
    transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
    pointerEvents: "all",
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        markerStart={markerStart}
        style={{ stroke: color, strokeWidth: selected ? width + 0.8 : width }}
      />
      {canEdit && !editing && (
        <path
          d={path}
          fill="none"
          stroke="transparent"
          strokeWidth={18}
          className="react-flow__edge-interaction"
          style={{ pointerEvents: "stroke", cursor: "text" }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            startEdit();
          }}
        />
      )}
      <EdgeLabelRenderer>
        {editing ? (
          <div
            className="nodrag nopan absolute"
            style={labelStyle}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <input
              autoFocus
              value={draft}
              maxLength={120}
              placeholder={translate("写点关联说明…")}
              aria-label={translate("连线说明")}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commit}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  cancel();
                }
              }}
              className="w-36 rounded-md border border-primary bg-background px-1.5 py-0.5 text-[11px] shadow-md outline-none"
            />
          </div>
        ) : edge?.label ? (
          <div
            className={
              "nodrag nopan absolute max-w-48 cursor-text rounded-md border bg-background/95 px-1.5 py-0.5 text-center text-[10px] leading-4 text-foreground shadow-sm " +
              (selected ? "border-primary/60" : "border-border/70")
            }
            style={labelStyle}
            title={canEdit ? translate("双击编辑连线说明") : undefined}
            onDoubleClick={(event) => {
              event.stopPropagation();
              startEdit();
            }}
          >
            {edge.label}
          </div>
        ) : selected && canEdit ? (
          <div
            className="pointer-events-none absolute whitespace-nowrap rounded bg-background/90 px-1.5 py-0.5 text-[10px] text-muted-foreground shadow-sm"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            {translate("双击连线添加说明")}
          </div>
        ) : null}
      </EdgeLabelRenderer>
    </>
  );
}

const edgeTypes = { board: BoardEdge };

/** 节点（含自由箭头虚拟端点）在画布坐标系里的包围盒。 */
function canvasNodeRect(node: CanvasNode) {
  const isAnchor = Boolean(parseAnchorId(node.id));
  const width = isAnchor ? ANCHOR_RADIUS * 2 : (node.width ?? 0);
  const height = isAnchor ? ANCHOR_RADIUS * 2 : (node.height ?? 0);
  return {
    x1: node.position.x,
    y1: node.position.y,
    x2: node.position.x + width,
    y2: node.position.y + height,
  };
}

/** 选中节点与选中连线端点的并集包围盒：属性条浮层的锚点。 */
function selectionBounds(nodes: CanvasNode[], edges: CanvasEdge[]) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  const include = (rect: { x1: number; y1: number; x2: number; y2: number }) => {
    x1 = Math.min(x1, rect.x1);
    y1 = Math.min(y1, rect.y1);
    x2 = Math.max(x2, rect.x2);
    y2 = Math.max(y2, rect.y2);
  };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (node.selected && !parseAnchorId(node.id)) include(canvasNodeRect(node));
  }
  for (const edge of edges) {
    if (!edge.selected) continue;
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (source) include(canvasNodeRect(source));
    if (target) include(canvasNodeRect(target));
  }
  if (!Number.isFinite(x1)) return null;
  return { x1, y1, x2, y2 };
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function toNodes(
  nodes: BoardNodeDTO[],
  edges: BoardEdgeDTO[],
  baseUrl: string | undefined,
  onCommitText: (nodeId: string, text: string) => void,
  onResize: (nodeId: string, width: number, height: number) => void,
  onMoveAnchor: (edgeId: string, end: "from" | "to", point: BoardPoint) => void,
  onOpenPreview: (nodeId: string) => void,
  readOnly: boolean,
  autoEditId?: string,
): CanvasNode[] {
  const result: CanvasNode[] = nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: { x: node.x, y: node.y },
    width: node.width,
    height: node.height,
    style: { width: node.width, height: node.height },
    draggable: !readOnly && !node.locked,
    data: {
      node,
      baseUrl,
      readOnly,
      onCommitText,
      onResize,
      onMoveAnchor,
      onOpenPreview,
      autoEdit: node.id === autoEditId,
    },
    // group 沉在底下，不抢内部节点的点击。
    zIndex: node.type === "group" ? -1 : Math.min(node.z, 1000),
  }));

  // 自由箭头的空端点用虚拟节点承载，复用 ReactFlow 的拖动与坐标变换。
  for (const edge of edges) {
    if (!edge.source_node_id) {
      const point = edge.from_point ?? { x: 0, y: 0 };
      result.push({
        id: anchorId(edge.id, "from"),
        type: ANCHOR_PREFIX + "anchor",
        position: { x: point.x - ANCHOR_RADIUS, y: point.y - ANCHOR_RADIUS },
        width: ANCHOR_RADIUS * 2,
        height: ANCHOR_RADIUS * 2,
        draggable: !readOnly,
        selectable: false,
        connectable: false,
        zIndex: 1001,
        data: {
          anchor: { edgeId: edge.id, end: "from" },
          readOnly,
          onCommitText,
          onResize,
          onMoveAnchor,
          onOpenPreview,
        },
      });
    }
    if (!edge.target_node_id) {
      const point = edge.to_point ?? { x: 120, y: 0 };
      result.push({
        id: anchorId(edge.id, "to"),
        type: ANCHOR_PREFIX + "anchor",
        position: { x: point.x - ANCHOR_RADIUS, y: point.y - ANCHOR_RADIUS },
        width: ANCHOR_RADIUS * 2,
        height: ANCHOR_RADIUS * 2,
        draggable: !readOnly,
        selectable: false,
        connectable: false,
        zIndex: 1001,
        data: {
          anchor: { edgeId: edge.id, end: "to" },
          readOnly,
          onCommitText,
          onResize,
          onMoveAnchor,
          onOpenPreview,
        },
      });
    }
  }
  return result;
}

function toEdges(
  edges: BoardEdgeDTO[],
  onCommitLabel?: (edgeId: string, label: string | undefined) => void,
  isReadOnly?: () => boolean,
): CanvasEdge[] {
  return edges.map((edge) => {
    const { stroke } = resolveBoardColor(edge.color);
    // marker 必须给明确颜色，undefined 在部分主题里会渲染成透明或过深。
    const markerColor = stroke ?? "var(--color-muted-foreground)";
    return {
      id: edge.id,
      source: edge.source_node_id ?? anchorId(edge.id, "from"),
      target: edge.target_node_id ?? anchorId(edge.id, "to"),
      sourceHandle: edge.from_side ?? undefined,
      targetHandle: edge.to_side ?? undefined,
      type: "board",
      data: { edge, onCommitLabel, isReadOnly },
      markerEnd:
        (edge.to_end ?? "arrow") === "none"
          ? undefined
          : {
              type: MarkerType.ArrowClosed,
              color: markerColor,
              width: 16,
              height: 16,
            },
      markerStart:
        edge.from_end === "arrow"
          ? { type: MarkerType.ArrowClosed, color: markerColor, width: 16, height: 16 }
          : undefined,
    };
  });
}

/** 画布接收的外部内容：内部素材、文本、截图、链接、本地文件。 */
export type BoardIngest =
  | { kind: "assets"; assetIds: string[]; point: BoardPoint }
  | { kind: "text"; text: string; point: BoardPoint }
  | { kind: "image"; blob: Blob; point: BoardPoint }
  | { kind: "url"; url: string; point: BoardPoint }
  | { kind: "files"; files: File[]; point: BoardPoint };

export interface BoardCanvasProps {
  nodes: BoardNodeDTO[];
  edges: BoardEdgeDTO[];
  baseUrl?: string;
  tool: BoardTool;
  shapeKind: BoardShapeKind;
  snapToGrid: boolean;
  snapToObjects: boolean;
  readOnly: boolean;
  initialViewport?: Viewport;
  /** 选中节点/连线时浮在选区上方的属性条（由父组件注入，本组件负责定位跟随）。 */
  propertyBar?: ReactNode;
  onCreateText: (x: number, y: number, variant?: string) => void;
  onCreateShape: (
    x: number,
    y: number,
    width: number,
    height: number,
    kind: BoardShapeKind,
  ) => void;
  onCreateGroup: (x: number, y: number, width: number, height: number) => void;
  onCreateFreeArrow: (from: BoardPoint, to: BoardPoint) => void;
  onCommitText: (nodeId: string, text: string) => void;
  onCommitEdgeLabel: (edgeId: string, label: string | undefined) => void;
  onPreviewNode: (nodeId: string) => void;
  onMoveNodes: (patches: { id: string; x: number; y: number }[]) => void;
  onResizeNode: (nodeId: string, width: number, height: number) => void;
  onConnect: (source: string, target: string, fromSide?: string, toSide?: string) => void;
  onMoveArrowPoint: (edgeId: string, end: "from" | "to", point: BoardPoint) => void;
  onSelectionChange: (selection: { nodeIds: string[]; edgeIds: string[] }) => void;
  onViewportChange: (viewport: Viewport) => void;
  onIngest: (payload: BoardIngest) => void;
  onToolDone: () => void;
}

export interface BoardCanvasHandle {
  /** 新建单个节点后就地插入，不重挂画布（重挂会重置视口）。 */
  addNode: (node: BoardNodeDTO) => void;
  /** 新连线就地插入：服务端写完回传，避免整图重取。 */
  addEdge: (edge: BoardEdgeDTO) => void;
  /** 批量导入后用服务端结果整体替换图。 */
  replaceGraph: (nodes: BoardNodeDTO[], edges: BoardEdgeDTO[]) => void;
  /** 视口中心的画布坐标：给「+ 卡片」按钮用。 */
  textPosition: () => BoardPoint;
  /** 最近一次指针所在的画布坐标：给粘贴落点用。 */
  lastPointer: () => BoardPoint | null;
  /** 屏幕客户区坐标 → 画布坐标：给桌面端原生文件拖放落点用。 */
  flowFromClient: (client: BoardPoint) => BoardPoint;
  focusNode: (nodeId: string) => void;
  fitView: () => void;
  setZoom: (zoom: number) => void;
  zoomBy: (factor: number) => void;
  getViewport: () => Viewport;
}

const BoardCanvasInner = forwardRef<BoardCanvasHandle, BoardCanvasProps>(
  function BoardCanvasInner(
    {
      nodes: initialNodes,
      edges: initialEdges,
      baseUrl,
      tool,
      shapeKind,
      snapToGrid,
      snapToObjects,
      readOnly,
      initialViewport,
      propertyBar,
      onCreateText,
      onCreateShape,
      onCreateGroup,
      onCreateFreeArrow,
      onCommitText,
      onCommitEdgeLabel,
      onPreviewNode,
      onMoveNodes,
      onResizeNode,
      onConnect,
      onMoveArrowPoint,
      onSelectionChange,
      onViewportChange,
      onIngest,
      onToolDone,
    },
    ref,
  ) {
  const { screenToFlowPosition, fitView: flowFitView, setCenter, setViewport, getViewport, zoomIn, zoomOut } =
    useReactFlow();
  const { zoom, x: viewportX, y: viewportY } = useViewport();
  const containerRef = useRef<HTMLDivElement>(null);

  const pointerRef = useRef<BoardPoint | null>(null);
  const toFlow = useCallback(
    (clientX: number, clientY: number): BoardPoint => {
      const point = screenToFlowPosition({ x: clientX, y: clientY });
      const result = { x: Math.round(point.x), y: Math.round(point.y) };
      pointerRef.current = result;
      return result;
    },
    [screenToFlowPosition],
  );

  const callbacksRef = useRef({
    onCommitText,
    onResizeNode,
    onMoveAnchor: onMoveArrowPoint,
    onCreateText,
    onCreateShape,
    onCreateGroup,
    onCreateFreeArrow,
    onCommitEdgeLabel,
    onPreviewNode,
    onSelectionChange,
    onViewportChange,
    onIngest,
    onToolDone,
    tool,
    shapeKind,
    readOnly,
    snapToObjects,
  });
  useEffect(() => {
    callbacksRef.current = {
      onCommitText,
      onResizeNode,
      onMoveAnchor: onMoveArrowPoint,
      onCreateText,
      onCreateShape,
      onCreateGroup,
      onCreateFreeArrow,
      onCommitEdgeLabel,
      onPreviewNode,
      onSelectionChange,
      onViewportChange,
      onIngest,
      onToolDone,
      tool,
      shapeKind,
      readOnly,
      snapToObjects,
    };
  });

  const commit = useCallback((nodeId: string, text: string) => callbacksRef.current.onCommitText(nodeId, text), []);
  const resize = useCallback((nodeId: string, width: number, height: number) => callbacksRef.current.onResizeNode(nodeId, width, height), []);
  const moveAnchor = useCallback((edgeId: string, end: "from" | "to", point: BoardPoint) => callbacksRef.current.onMoveAnchor(edgeId, end, point), []);
  const commitLabel = useCallback((edgeId: string, label: string | undefined) => callbacksRef.current.onCommitEdgeLabel(edgeId, label), []);
  const openPreview = useCallback((nodeId: string) => callbacksRef.current.onPreviewNode(nodeId), []);
  const isReadOnly = useCallback(() => callbacksRef.current.readOnly, []);

  // 稳定代理：只在事件回调里读 ref，不在渲染期取值。
  // oxlint-disable-next-line react/refs
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(
    // oxlint-disable-next-line react/refs
    toNodes(
      // oxlint-disable-next-line react/refs
      initialNodes,
      // oxlint-disable-next-line react/refs
      initialEdges,
      baseUrl,
      // oxlint-disable-next-line react/refs
      commit,
      // oxlint-disable-next-line react/refs
      resize,
      // oxlint-disable-next-line react/refs
      moveAnchor,
      // oxlint-disable-next-line react/refs
      openPreview,
      // oxlint-disable-next-line react/refs
      readOnly,
    ),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<CanvasEdge>(
    toEdges(
      initialEdges,
      // oxlint-disable-next-line react/refs
      commitLabel,
      // oxlint-disable-next-line react/refs
      isReadOnly,
    ),
  );

  // 只读切换时同步可交互性与编辑权限。
  useEffect(() => {
    setNodes((previous) =>
      previous.map((node) => {
        const draggable = !readOnly && (parseAnchorId(node.id) ? true : !node.data.node?.locked);
        if (node.draggable === draggable && node.data.readOnly === readOnly) return node;
        return { ...node, draggable, data: { ...node.data, readOnly } };
      }),
    );
  }, [readOnly, setNodes]);

  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  // 属性条浮层需要知道选区包围盒 → 画布坐标 → 相对容器的屏幕坐标。
  const barRef = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [barSize, setBarSize] = useState({ width: 0, height: 0 });
  const activeBounds = selectionBounds(nodes, edges);
  const showPropertyBar = Boolean(propertyBar && activeBounds);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () =>
      setCanvasSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!showPropertyBar) return;
    const element = barRef.current;
    if (!element) return;
    const update = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      setBarSize((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [showPropertyBar]);

  useEffect(() => {
    const active = new Set(selectedEdgeIds);
    setNodes((previous) => {
      let changed = false;
      const next = previous.map((node) => {
        const anchor = parseAnchorId(node.id);
        if (!anchor) return node;
        const isActive = active.has(anchor.edgeId);
        if (Boolean(node.data.anchorActive) === isActive) return node;
        changed = true;
        return { ...node, data: { ...node.data, anchorActive: isActive } };
      });
      return changed ? next : previous;
    });
  }, [selectedEdgeIds, setNodes]);

  const selectionKey = useRef("");
  const handleSelectionChange = useCallback(
    ({ nodes: selNodes, edges: selEdges }: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
      const nodeIds = selNodes
        .filter((n) => !parseAnchorId(n.id))
        .map((n) => n.id);
      const edgeIds = selEdges.map((e) => e.id);
      const key = `${nodeIds.join(",")}|${edgeIds.join(",")}`;
      if (key === selectionKey.current) return;
      selectionKey.current = key;
      setSelectedEdgeIds((previous) =>
        previous.length === edgeIds.length &&
        previous.every((value, index) => value === edgeIds[index])
          ? previous
          : edgeIds,
      );
      callbacksRef.current.onSelectionChange({ nodeIds, edgeIds });
    },
    [],
  );

  useImperativeHandle(
    ref,
    () => ({
      addNode: (node) => {
        setNodes((previous) => [
          ...previous,
          ...toNodes([node], [], baseUrl, commit, resize, moveAnchor, openPreview, readOnly, node.id),
        ]);
      },
      addEdge: (edge) => {
        setEdges((previous) => [...previous, ...toEdges([edge], commitLabel, isReadOnly)]);
        setNodes((previous) => [
          ...previous,
          ...toNodes([], [edge], baseUrl, commit, resize, moveAnchor, openPreview, readOnly),
        ]);
      },
      replaceGraph: (nextNodes, nextEdges) => {
        setNodes(toNodes(nextNodes, nextEdges, baseUrl, commit, resize, moveAnchor, openPreview, readOnly));
        setEdges(toEdges(nextEdges, commitLabel, isReadOnly));
      },
      textPosition: () => {
        const rect = document.querySelector(".react-flow")?.getBoundingClientRect();
        if (!rect) return { x: 80, y: 80 };
        const point = screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        });
        return { x: Math.round(point.x), y: Math.round(point.y) };
      },
      lastPointer: () => pointerRef.current,
      flowFromClient: (client) => toFlow(client.x, client.y),
      focusNode: (nodeId) => {
        const target = initialNodes.find((n) => n.id === nodeId);
        if (!target) return;
        setCenter(
          target.x + target.width / 2,
          target.y + target.height / 2,
          { zoom: 1, duration: 250 },
        );
        setNodes((previous) =>
          previous.map((n) => ({ ...n, selected: n.id === nodeId })),
        );
      },
      fitView: () => void flowFitView({ padding: 0.25, maxZoom: 1, duration: 200 }),
      setZoom: (zoom) => void setViewport({ ...getViewport(), zoom }, { duration: 150 }),
      zoomBy: (factor) => {
        if (factor > 1) void zoomIn({ duration: 150 });
        else void zoomOut({ duration: 150 });
      },
      getViewport,
    }),
    [
      initialNodes,
      baseUrl,
      readOnly,
      setNodes,
      setEdges,
      commit,
      resize,
      moveAnchor,
      commitLabel,
      isReadOnly,
      openPreview,
      screenToFlowPosition,
      toFlow,
      flowFitView,
      setCenter,
      setViewport,
      getViewport,
      zoomIn,
      zoomOut,
    ],
  );

  // 绘制预览：按住拖拽画形状或自由箭头，松手落库并回到选择工具。
  const [draft, setDraft] = useState<{
    start: BoardPoint;
    current: BoardPoint;
    startClient: BoardPoint;
    currentClient: BoardPoint;
  } | null>(null);
  const dragStartRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".react-flow")) return;
      if (target.closest(".react-flow__controls, .react-flow__minimap, .react-flow__handle")) return;
      const { tool: currentTool, readOnly: locked } = callbacksRef.current;
      if (locked || (currentTool !== "shape" && currentTool !== "free-arrow" && currentTool !== "group")) return;
      if (event.button !== 0) return;
      const start = toFlow(event.clientX, event.clientY);
      const container = containerRef.current?.getBoundingClientRect();
      const startClient = {
        x: event.clientX - (container?.left ?? 0),
        y: event.clientY - (container?.top ?? 0),
      };
      dragStartRef.current = { clientX: event.clientX, clientY: event.clientY };
      setDraft({ start, current: start, startClient, currentClient: startClient });
    },
    [toFlow],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const container = containerRef.current?.getBoundingClientRect();
      const currentClient = {
        x: event.clientX - (container?.left ?? 0),
        y: event.clientY - (container?.top ?? 0),
      };
      const point = toFlow(event.clientX, event.clientY);
      setDraft((previous) =>
        previous ? { ...previous, current: point, currentClient } : null,
      );
    },
    [toFlow],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!draft || !dragStartRef.current) return;
      const end = toFlow(event.clientX, event.clientY);
      const start = draft.start;
      const moved =
        Math.abs(event.clientX - dragStartRef.current.clientX) > 4 ||
        Math.abs(event.clientY - dragStartRef.current.clientY) > 4;
      setDraft(null);
      dragStartRef.current = null;
      const {
        tool: currentTool,
        shapeKind: kind,
        onCreateShape: makeShape,
        onCreateGroup: makeGroup,
        onCreateFreeArrow: makeArrow,
        onToolDone: done,
      } = callbacksRef.current;
      if (currentTool === "shape") {
        const box = moved
          ? clampSize(Math.abs(end.x - start.x), Math.abs(end.y - start.y))
          : { width: 220, height: 140 };
        makeShape(Math.min(start.x, end.x), Math.min(start.y, end.y), box.width, box.height, kind);
        done();
      } else if (currentTool === "group") {
        const box = moved
          ? clampSize(Math.abs(end.x - start.x), Math.abs(end.y - start.y))
          : defaultSize("group");
        makeGroup(Math.min(start.x, end.x), Math.min(start.y, end.y), box.width, box.height);
        done();
      } else if (currentTool === "free-arrow" && moved) {
        makeArrow(start, end);
        done();
      }
    },
    [draft, toFlow],
  );

  // 鼠标悬停才显示锚点的标志：drawing 工具下也常显，方便连线。
  const lastPaneClick = useRef<{ at: number; x: number; y: number } | null>(null);
  const handlePaneClick = useCallback(
    (event: React.MouseEvent) => {
      const { tool: currentTool, readOnly: locked, onCreateText: makeText, onToolDone: done } =
        callbacksRef.current;
      if (locked) return;
      const point = toFlow(event.clientX, event.clientY);
      if (currentTool === "text" || currentTool === "note") {
        makeText(point.x, point.y, currentTool === "note" ? "note" : "card");
        done();
        return;
      }
      if (currentTool !== "select") return;
      const now = Date.now();
      const previous = lastPaneClick.current;
      lastPaneClick.current = { at: now, x: event.clientX, y: event.clientY };
      if (
        previous &&
        now - previous.at < 320 &&
        Math.abs(event.clientX - previous.x) < 6 &&
        Math.abs(event.clientY - previous.y) < 6
      ) {
        lastPaneClick.current = null;
        // 以点击处为左上角，和 Obsidian「双击处就是新卡片左上角」的手感一致。
        makeText(Math.round(point.x), Math.round(point.y), "card");
      }
    },
    [toFlow],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) {
        return;
      }
      onConnect(
        connection.source,
        connection.target,
        connection.sourceHandle ?? undefined,
        connection.targetHandle ?? undefined,
      );
    },
    [onConnect],
  );

  const handleNodeDragStop = useCallback(
    (_event: unknown, _node: CanvasNode, dragged: CanvasNode[]) => {
      const patches: { id: string; x: number; y: number }[] = [];
      for (const item of dragged) {
        const anchor = parseAnchorId(item.id);
        if (anchor) {
          callbacksRef.current.onMoveAnchor(anchor.edgeId, anchor.end, {
            x: Math.round(item.position.x + ANCHOR_RADIUS),
            y: Math.round(item.position.y + ANCHOR_RADIUS),
          });
        } else {
          patches.push({
            id: item.id,
            x: Math.round(item.position.x),
            y: Math.round(item.position.y),
          });
        }
      }
      if (patches.length) {
        if (callbacksRef.current.snapToObjects) {
          const threshold = 8;
          const boxes = initialNodes.map((n) => ({
            x1: n.x,
            y1: n.y,
            x2: n.x + n.width,
            y2: n.y + n.height,
          }));
          for (const patch of patches) {
            const moved = initialNodes.find((n) => n.id === patch.id);
            if (!moved) continue;
            let { x, y } = patch;
            for (const box of boxes) {
              if (Math.abs(x - box.x2) < threshold) x = box.x2;
              else if (Math.abs(x + moved.width - box.x1) < threshold) x = box.x1 - moved.width;
              if (Math.abs(y - box.y2) < threshold) y = box.y2;
              else if (Math.abs(y + moved.height - box.y1) < threshold) y = box.y1 - moved.height;
            }
            patch.x = Math.round(x);
            patch.y = Math.round(y);
          }
        }
        onMoveNodes(patches);
      }
    },
    [onMoveNodes, initialNodes],
  );

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const types = Array.from(event.dataTransfer.types);
      const point = toFlow(event.clientX, event.clientY);
      const ingest = callbacksRef.current.onIngest;
      if (types.includes(HDM_ASSET_IDS_MIME)) {
        event.preventDefault();
        const assetIds = parseAssetIdsTransfer(
          event.dataTransfer.getData(HDM_ASSET_IDS_MIME),
        );
        if (assetIds.length) ingest({ kind: "assets", assetIds, point });
        return;
      }
      if (types.includes("Files") && event.dataTransfer.files.length > 0) {
        event.preventDefault();
        ingest({ kind: "files", files: Array.from(event.dataTransfer.files), point });
        return;
      }
      const rawUrl = (
        event.dataTransfer.getData("text/uri-list") ||
        event.dataTransfer.getData("text/plain") ||
        ""
      ).split("\n")[0].trim();
      if (isHttpUrl(rawUrl)) {
        event.preventDefault();
        ingest({ kind: "url", url: rawUrl, point });
      }
    },
    [toFlow],
  );

  const handleDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer.types);
    if (
      types.includes(HDM_ASSET_IDS_MIME) ||
      types.includes("Files") ||
      types.includes("text/uri-list") ||
      types.includes("text/plain")
    ) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  }, []);

  const drawing = tool === "shape" || tool === "free-arrow" || tool === "group";
  const paneStyle: React.CSSProperties = drawing
    ? { cursor: "crosshair" }
    : tool === "pan"
      ? { cursor: "grab" }
      : {};

  // 属性条浮层：贴选区上沿 10px，上方空间不足翻到下方，水平夹在画布内。
  const barPosition: React.CSSProperties | null = (() => {
    if (!propertyBar || !activeBounds || canvasSize.width <= 0) return null;
    const margin = 8;
    const gap = 10;
    const screenLeft = activeBounds.x1 * zoom + viewportX;
    const screenRight = activeBounds.x2 * zoom + viewportX;
    const screenTop = activeBounds.y1 * zoom + viewportY;
    const screenBottom = activeBounds.y2 * zoom + viewportY;
    const barWidth = barSize.width || 320;
    const barHeight = barSize.height || 40;
    const half = barWidth / 2;
    const centerX = Math.min(
      Math.max((screenLeft + screenRight) / 2, half + margin),
      Math.max(half + margin, canvasSize.width - half - margin),
    );
    const above = screenTop - gap - barHeight >= margin;
    const top = above
      ? screenTop - gap
      : Math.min(
          screenBottom + gap,
          Math.max(margin, canvasSize.height - barHeight - margin),
        );
    return {
      left: centerX,
      top,
      transform: above ? "translate(-50%, -100%)" : "translate(-50%, 0)",
    };
  })();

  // 绘制中的形状/分组作为临时节点插入，松手后由父组件落库。
  const renderedNodes: CanvasNode[] =
    draft && (tool === "shape" || tool === "group")
      ? [
          ...nodes,
          {
            id: "__hdm_draft_shape",
            type: "draft-shape",
            position: {
              x: Math.min(draft.start.x, draft.current.x),
              y: Math.min(draft.start.y, draft.current.y),
            },
            width: Math.abs(draft.current.x - draft.start.x),
            height: Math.abs(draft.current.y - draft.start.y),
            style: {
              width: Math.abs(draft.current.x - draft.start.x),
              height: Math.abs(draft.current.y - draft.start.y),
            },
            selectable: false,
            draggable: false,
            zIndex: 1002,
            data: {
              onCommitText: commit,
              onResize: resize,
              onMoveAnchor: moveAnchor,
              onOpenPreview: openPreview,
            },
          },
        ]
      : nodes;

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
    >
      <ReactFlow
        nodes={renderedNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onPaneClick={handlePaneClick}
        onConnect={handleConnect}
        onNodeDragStop={handleNodeDragStop}
        onSelectionChange={handleSelectionChange}
        onMoveEnd={(_event, vp) => callbacksRef.current.onViewportChange(vp)}
        onInit={(instance) => {
          if (initialViewport) void instance.setViewport(initialViewport);
        }}
        // loose：四边任意 handle 都能当起点或终点，对应 JSON Canvas 的 from_side/to_side。
        connectionMode={ConnectionMode.Loose}
        fitView={!initialViewport}
        fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
        defaultViewport={initialViewport}
        minZoom={0.2}
        maxZoom={2}
        nodesDraggable={!readOnly && tool === "select"}
        nodesConnectable={!readOnly && tool === "select"}
        elementsSelectable={!drawing}
        panOnDrag={!drawing}
        selectionOnDrag={tool === "select"}
        snapToGrid={snapToGrid}
        snapGrid={[20, 20]}
        zoomOnDoubleClick={false}
        deleteKeyCode={null}
        proOptions={{ hideAttribution: true }}
        className="h-full w-full"
        style={paneStyle}
      >
        <Background gap={20} size={1} />
        <Controls
          showInteractive={false}
          className="!overflow-hidden !rounded-lg !border !border-border !shadow-sm"
        />
        <MiniMap
          pannable
          zoomable
          style={{ width: 132, height: 92 }}
          className="!overflow-hidden !rounded-lg !border !border-border !bg-background/85 !shadow-sm"
          maskColor="color-mix(in srgb, var(--color-muted-foreground) 12%, transparent)"
          nodeColor={() => "var(--color-muted-foreground)"}
        />
      </ReactFlow>
      {propertyBar && barPosition && (
        <div
          ref={barRef}
          className="pointer-events-auto absolute z-30"
          style={barPosition}
        >
          {propertyBar}
        </div>
      )}
      {draft && tool === "free-arrow" && (
        <>
          <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
            <line
              x1={draft.startClient.x}
              y1={draft.startClient.y}
              x2={draft.currentClient.x}
              y2={draft.currentClient.y}
              stroke="var(--color-primary)"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
            <circle
              cx={draft.startClient.x}
              cy={draft.startClient.y}
              r={4}
              fill="var(--color-primary)"
            />
          </svg>
          <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-background/90 px-2 py-1 text-[10px] text-muted-foreground shadow-sm">
            {translate("拖到节点边缘可吸附，松开画出自由箭头")}
          </div>
        </>
      )}
    </div>
  );
  },
);

/**
 * 画布：节点拖动 / 连线 / 尺寸 / 文本编辑都在这里，位置以服务端为准。
 * 父组件不要在建节点后重挂本组件（会触发 fitView 重置视口）。
 */
export const BoardCanvas = forwardRef<BoardCanvasHandle, BoardCanvasProps>(
  function BoardCanvas(props, ref) {
    return (
      <ReactFlowProvider>
        <BoardCanvasInner {...props} ref={ref} />
      </ReactFlowProvider>
    );
  },
);
