import { translate } from "@/i18n";
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Background,
  ConnectionMode,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { File, Globe2, Image as ImageIcon } from "lucide-react";
import { assetsApi } from "@/api/assets";
import { FileIcon } from "@/components/FileIcon";
import type { BoardEdgeDTO, BoardEdgeSide, BoardNodeDTO } from "@/api/types";

/** 节点渲染需要的全部数据；回调由父组件注入，节点不直接碰查询层。 */
interface CanvasNodeData extends Record<string, unknown> {
  node: BoardNodeDTO;
  baseUrl?: string;
  /** 刚双击新建的卡片：挂载后直接进编辑态，省掉「再点一次」。 */
  autoEdit?: boolean;
  onCommitText: (nodeId: string, text: string) => void;
  onResize: (nodeId: string, width: number, height: number) => void;
}

type CanvasNode = Node<CanvasNodeData>;

/** 四边锚点：handle id 就是 JSON Canvas 的 `from_side` / `to_side` 取值。 */
const SIDES: { side: BoardEdgeSide; position: Position }[] = [
  { side: "top", position: Position.Top },
  { side: "right", position: Position.Right },
  { side: "bottom", position: Position.Bottom },
  { side: "left", position: Position.Left },
];

/** 鼠标悬停才显形，避免节点四周挂满小圆点。 */
function SideHandles() {
  return (
    <>
      {SIDES.map(({ side, position }) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={position}
          className="!size-2.5 !border-2 !border-background !bg-primary opacity-0 transition-opacity group-hover:opacity-100"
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
function NodeShell({ selected, children }: { selected: boolean; children: ReactNode }) {
  return (
    <div
      className={
        "group flex h-full w-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm transition-colors " +
        (selected ? "border-primary ring-2 ring-primary/25" : "border-border")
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

/** text 节点：双击进入编辑，失焦或 Ctrl/Cmd+Enter 保存，Esc 取消。 */
function TextCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const initial = data.node.text ?? "";
  // 本地持有正文：提交后不依赖服务端回读，避免输入过程被查询结果打断。
  const [text, setText] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(Boolean(data.autoEdit));

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next === text) {
      return;
    }
    setText(next);
    data.onCommitText(id, next);
  };

  return (
    <>
      <Resizer
        selected={selected && !editing}
        nodeId={id}
        onResize={data.onResize}
        minWidth={140}
        minHeight={72}
      />
      <NodeShell selected={selected}>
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
            onDoubleClick={() => {
              setDraft(text);
              setEditing(true);
            }}
            className="h-full w-full cursor-text overflow-hidden whitespace-pre-wrap break-words px-2.5 py-2 text-[12px] leading-5"
          >
            {text || <span className="text-muted-foreground/70">{translate("双击编辑…")}</span>}
          </div>
        )}
      </NodeShell>
    </>
  );
}

/** file 节点：素材缩略图 + 文件名。 */
function FileCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const asset = data.node.asset;
  const [broken, setBroken] = useState(false);
  const showThumbnail = Boolean(
    data.baseUrl && asset?.has_thumbnail && !broken,
  );

  return (
    <>
      <Resizer
        selected={selected}
        nodeId={id}
        onResize={data.onResize}
        minWidth={120}
        minHeight={88}
      />
      <NodeShell selected={selected}>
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
  const asset = data.node.asset;
  return (
    <>
      <Resizer
        selected={selected}
        nodeId={id}
        onResize={data.onResize}
        minWidth={140}
        minHeight={72}
      />
      <NodeShell selected={selected}>
        <SideHandles />
        <div className="flex min-h-0 flex-1 flex-col justify-center gap-1 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate text-[11px] font-medium" title={asset?.file_name}>
              {asset?.file_name ?? translate("链接已删除")}
            </span>
          </div>
          <span className="truncate text-[10px] text-muted-foreground" title={asset?.source_url}>
            {asset?.source_url ?? ""}
          </span>
        </div>
      </NodeShell>
    </>
  );
}

/** group 节点：虚线分组框，`text` 当标签。内层 `pointer-events-none` 才不会挡住内部节点。 */
function GroupCanvasNode({ id, data, selected }: NodeProps<CanvasNode>) {
  return (
    <>
      <Resizer
        selected={selected}
        nodeId={id}
        onResize={data.onResize}
        minWidth={180}
        minHeight={120}
      />
      <div
        className={
          "pointer-events-none flex h-full w-full flex-col rounded-xl border-2 border-dashed bg-primary/[0.03] px-2 py-1 " +
          (selected ? "border-primary/70" : "border-border")
        }
      >
        {data.node.text && (
          <span className="truncate text-[11px] font-medium text-muted-foreground">
            {data.node.text}
          </span>
        )}
      </div>
    </>
  );
}

/** 必须模块级定义：渲染期现造组件会让 React Flow 每次重挂节点。 */
const nodeTypes = {
  text: TextCanvasNode,
  file: FileCanvasNode,
  link: LinkCanvasNode,
  group: GroupCanvasNode,
};

function toNodes(
  nodes: BoardNodeDTO[],
  baseUrl: string | undefined,
  onCommitText: (nodeId: string, text: string) => void,
  onResize: (nodeId: string, width: number, height: number) => void,
  autoEditId?: string,
): CanvasNode[] {
  return nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: { x: node.x, y: node.y },
    width: node.width,
    height: node.height,
    style: { width: node.width, height: node.height },
    data: {
      node,
      baseUrl,
      onCommitText,
      onResize,
      autoEdit: node.id === autoEditId,
    },
    // group 沉在底下，不抢内部节点的点击。
    zIndex: node.type === "group" ? -1 : 0,
  }));
}

function toEdges(edges: BoardEdgeDTO[]): Edge[] {
  return edges.map((edge) => ({
    id: edge.id,
    source: edge.source_node_id,
    target: edge.target_node_id,
    sourceHandle: edge.from_side ?? "right",
    targetHandle: edge.to_side ?? "left",
    label: edge.label,
    type: "smoothstep",
    markerEnd: edge.to_end === "none" ? undefined : { type: MarkerType.ArrowClosed },
    markerStart: edge.from_end === "arrow" ? { type: MarkerType.ArrowClosed } : undefined,
    style: { strokeWidth: 1.5 },
  }));
}

interface BoardCanvasProps {
  nodes: BoardNodeDTO[];
  edges: BoardEdgeDTO[];
  baseUrl?: string;
  /** 双击空白：在画布坐标处新建 text 节点。 */
  onCreateText: (x: number, y: number) => void;
  onCommitText: (nodeId: string, text: string) => void;
  onMoveNode: (nodeId: string, x: number, y: number) => void;
  onResizeNode: (nodeId: string, width: number, height: number) => void;
  onConnect: (source: string, target: string, fromSide?: string, toSide?: string) => void;
  onRemoveNode: (nodeId: string) => void;
  onRemoveEdge: (edgeId: string) => void;
}

export interface BoardCanvasHandle {
  /** 新建单个节点后就地插入，不重挂画布（重挂会重置视口）。 */
  addNode: (node: BoardNodeDTO) => void;
  /** 新连线就地插入：服务端写完回传，避免整图重取。 */
  addEdge: (edge: BoardEdgeDTO) => void;
  /** 批量导入后用服务端结果整体替换图。 */
  replaceGraph: (nodes: BoardNodeDTO[], edges: BoardEdgeDTO[]) => void;
  /** 视口中心的画布坐标：给「+ 卡片」按钮用，避免卡片叠在左上角。 */
  textPosition: () => { x: number; y: number };
}

const BoardCanvasInner = forwardRef<BoardCanvasHandle, BoardCanvasProps>(
  function BoardCanvasInner(
    {
      nodes: initialNodes,
      edges: initialEdges,
      baseUrl,
      onCreateText,
      onCommitText,
      onMoveNode,
      onResizeNode,
      onConnect,
      onRemoveNode,
      onRemoveEdge,
    },
    ref,
  ) {
  const { screenToFlowPosition } = useReactFlow();

  // 回调走 ref，避免每次父组件重渲染都让 useNodesState 的初始值变化。
  const commitRef = useRef(onCommitText);
  commitRef.current = onCommitText;
  const resizeRef = useRef(onResizeNode);
  resizeRef.current = onResizeNode;

  const commit = useCallback((nodeId: string, text: string) => commitRef.current(nodeId, text), []);
  const resize = useCallback(
    (nodeId: string, width: number, height: number) => resizeRef.current(nodeId, width, height),
    [],
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(
    toNodes(initialNodes, baseUrl, commit, resize),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toEdges(initialEdges));

  useImperativeHandle(
    ref,
    () => ({
      addNode: (node) => {
        setNodes((previous) => [
          ...previous,
          ...toNodes([node], baseUrl, commit, resize, node.id),
        ]);
      },
      addEdge: (edge) => {
        setEdges((previous) => [...previous, ...toEdges([edge])]);
      },
      replaceGraph: (nextNodes, nextEdges) => {
        setNodes(toNodes(nextNodes, baseUrl, commit, resize));
        setEdges(toEdges(nextEdges));
      },
      textPosition: () => {
        const rect = document.querySelector(".react-flow")?.getBoundingClientRect();
        if (!rect) {
          return { x: 80, y: 80 };
        }
        const point = screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        });
        return { x: Math.round(point.x), y: Math.round(point.y) };
      },
    }),
    [baseUrl, commit, resize, screenToFlowPosition, setEdges, setNodes],
  );

  // React Flow 没有 pane 级 double click，用两次点击的间隔与位移自己判。
  const lastPaneClick = useRef<{ at: number; x: number; y: number } | null>(null);
  const handlePaneClick = useCallback(
    (event: React.MouseEvent) => {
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
        const point = screenToFlowPosition({ x: event.clientX, y: event.clientY });
        // 以点击处为左上角，和 Obsidian「双击处就是新卡片左上角」的手感一致。
        onCreateText(Math.round(point.x), Math.round(point.y));
      }
    },
    [onCreateText, screenToFlowPosition],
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
    (_event: unknown, node: CanvasNode) => {
      onMoveNode(node.id, Math.round(node.position.x), Math.round(node.position.y));
    },
    [onMoveNode],
  );

  const handleNodesDelete = useCallback(
    (removed: CanvasNode[]) => {
      removed.forEach((node) => onRemoveNode(node.id));
    },
    [onRemoveNode],
  );

  const handleEdgesDelete = useCallback(
    (removed: Edge[]) => {
      removed.forEach((edge) => onRemoveEdge(edge.id));
    },
    [onRemoveEdge],
  );

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onPaneClick={handlePaneClick}
      onConnect={handleConnect}
      onNodeDragStop={handleNodeDragStop}
      onNodesDelete={handleNodesDelete}
      onEdgesDelete={handleEdgesDelete}
      // loose：四边任意 handle 都能当起点或终点，对应 JSON Canvas 的 from_side/to_side。
      connectionMode={ConnectionMode.Loose}
      fitView
      fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
      minZoom={0.2}
      maxZoom={2}
      deleteKeyCode={["Backspace", "Delete"]}
      proOptions={{ hideAttribution: true }}
      className="h-full w-full"
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        className="!bg-muted/80"
        nodeColor={() => "var(--color-muted-foreground)"}
      />
    </ReactFlow>
  );
  },
);

/**
 * 画布：节点拖动 / 连线 / 尺寸 / 文本编辑都在这里，位置以服务端为准。
 *
 * 父组件**不要**在写操作后重挂本组件（会触发 fitView 重置视口）：
 * 新建节点走 `addNode`、批量导入走 `replaceGraph`，都是就地改 state。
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
