import { translate } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  FileText,
  Globe2,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { assetsApi, boardsApi } from "@/api/assets";
import type {
  AssetDTO,
  BoardAssetSummary,
  BoardContent,
  BoardDetailDTO,
  BoardEdgeDTO,
  BoardEdgeSide,
  BoardNodeDTO,
  BoardNodeType,
} from "@/api/types";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import { queryKeys } from "./hooks";
import { BoardCanvas, type BoardCanvasHandle } from "./BoardCanvas";
import { AddBoardAssetsDialog } from "./AddBoardAssetsDialog";
import { useAssetsPaths } from "@assets/_paths";
import { describeError } from "@/lib/errors";

interface BoardViewProps {
  boardId: string;
}

type BoardViewMode = "canvas" | "list";

const SAVE_DEBOUNCE_MS = 400;

function defaultSize(nodeType: BoardNodeType): { width: number; height: number } {
  switch (nodeType) {
    case "text":
      return { width: 240, height: 120 };
    case "group":
      return { width: 320, height: 200 };
    case "link":
      return { width: 240, height: 140 };
    default:
      return { width: 172, height: 148 };
  }
}

function toContent(nodes: BoardNodeDTO[], edges: BoardEdgeDTO[]): BoardContent {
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
    })),
  };
}

function assetSummary(asset: AssetDTO): BoardAssetSummary {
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

function itemCount(nodes: BoardNodeDTO[]): number {
  return nodes.filter((node) => node.type !== "group").length;
}

/** 列表里每行右侧的类型角标。 */
function nodeIcon(node: BoardNodeDTO) {
  const className = "size-3.5 shrink-0 text-muted-foreground";
  if (node.type === "text") return <FileText className={className} aria-hidden />;
  if (node.type === "link") return <Globe2 className={className} aria-hidden />;
  if (node.type === "group") return <Square className={className} aria-hidden />;
  return <FileText className={className} aria-hidden />;
}

/** 列表视图里的标题：text 用正文，其余用文件名。 */
function nodeTitle(node: BoardNodeDTO): string {
  if (node.type === "text") {
    const text = (node.text ?? "").trim();
    return text.length > 0 ? text : translate("空白卡片");
  }
  if (node.type === "group") {
    return node.text?.trim() || translate("分组");
  }
  return node.asset?.file_name ?? translate("素材已删除");
}

function nodeSubtitle(node: BoardNodeDTO): string {
  if (node.type === "text") return translate("文本卡片");
  if (node.type === "group") return translate("分组");
  if (node.type === "link") return translate("链接");
  return node.asset?.extension ?? translate("文件");
}

/** 列表视图：画布的「目录」，快速定位与删除，不承担排序编辑。 */
function BoardListView({
  nodes,
  baseUrl,
  onRemove,
}: {
  nodes: BoardNodeDTO[];
  baseUrl?: string;
  onRemove: (nodeId: string) => void;
}) {
  if (nodes.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-xs text-muted-foreground">{translate("画布还是空的。")}</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto px-5 py-3">
      <ul className="divide-y divide-border/70">
        {nodes.map((node) => (
          <li key={node.id} className="flex items-center gap-3 py-2">
            <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
              {baseUrl && node.asset?.has_thumbnail ? (
                <img
                  src={assetsApi.thumbnailUrl(baseUrl, node.asset.id, "small")}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
              ) : (
                nodeIcon(node)
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium" title={nodeTitle(node)}>
                {nodeTitle(node)}
              </p>
              <p className="text-[10px] text-muted-foreground">
                {nodeSubtitle(node)}
                {node.type === "file" && node.asset?.width && node.asset.height
                  ? ` · ${node.asset.width}×${node.asset.height}`
                  : ""}
              </p>
            </div>
            <button
              type="button"
              aria-label={translate("删除节点 {{p0}}", { p0: nodeTitle(node) })}
              onClick={() => onRemove(node.id)}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 画布页：画布为主、列表为辅。
 *
 * 节点/边在本地维护，节流 `PATCH content` 落库；不回读详情，避免 `fitView` 重置视口。
 */
export function BoardView({ boardId }: BoardViewProps) {
  const baseUrl = useApiBaseUrl();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const canvasRef = useRef<BoardCanvasHandle>(null);

  const [mode, setMode] = useState<BoardViewMode>("canvas");
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<BoardNodeDTO[]>([]);
  const [edges, setEdges] = useState<BoardEdgeDTO[]>([]);

  const seededFor = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graphRef = useRef({ nodes, edges });
  graphRef.current = { nodes, edges };
  const dirtyRef = useRef(false);

  const detailQuery = useQuery({
    queryKey: queryKeys.boardDetail(boardId),
    queryFn: () => boardsApi.detail(boardId),
  });
  const detail = detailQuery.data;

  useEffect(() => {
    seededFor.current = null;
    dirtyRef.current = false;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  }, [boardId]);

  useEffect(() => {
    if (!detail || seededFor.current === boardId) return;
    seededFor.current = boardId;
    setNodes(detail.nodes);
    setEdges(detail.edges);
  }, [boardId, detail]);

  const persistContent = useCallback(
    async (nextNodes: BoardNodeDTO[], nextEdges: BoardEdgeDTO[]) => {
      try {
        const board = await boardsApi.update(boardId, {
          content: toContent(nextNodes, nextEdges),
        });
        dirtyRef.current = false;
        setError(null);
        queryClient.setQueryData<BoardDetailDTO>(queryKeys.boardDetail(boardId), (previous) =>
          previous
            ? { ...previous, board, nodes: nextNodes, edges: nextEdges }
            : { board, nodes: nextNodes, edges: nextEdges },
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
      } catch (cause) {
        setError(describeError(cause));
      }
    },
    [boardId, queryClient],
  );

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      const snapshot = graphRef.current;
      void persistContent(snapshot.nodes, snapshot.edges);
    }, SAVE_DEBOUNCE_MS);
  }, [persistContent]);

  const flushSave = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!dirtyRef.current) return;
    const snapshot = graphRef.current;
    await persistContent(snapshot.nodes, snapshot.edges);
  }, [persistContent]);

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (dirtyRef.current) {
        const snapshot = graphRef.current;
        void boardsApi.update(boardId, { content: toContent(snapshot.nodes, snapshot.edges) });
      }
    },
    [boardId],
  );

  const patchCache = useCallback(
    (nextNodes: BoardNodeDTO[], nextEdges: BoardEdgeDTO[]) => {
      queryClient.setQueryData<BoardDetailDTO>(queryKeys.boardDetail(boardId), (previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          nodes: nextNodes,
          edges: nextEdges,
          board: { ...previous.board, item_count: itemCount(nextNodes) },
        };
      });
    },
    [boardId, queryClient],
  );

  const commitGraph = useCallback(
    (nextNodes: BoardNodeDTO[], nextEdges: BoardEdgeDTO[]) => {
      setNodes(nextNodes);
      setEdges(nextEdges);
      graphRef.current = { nodes: nextNodes, edges: nextEdges };
      patchCache(nextNodes, nextEdges);
      scheduleSave();
    },
    [patchCache, scheduleSave],
  );

  const createText = useCallback(
    (position: { x: number; y: number }) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const size = defaultSize("text");
      const node: BoardNodeDTO = {
        id: crypto.randomUUID(),
        type: "text",
        text: "",
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        z: currentNodes.length,
      };
      commitGraph([...currentNodes, node], currentEdges);
      canvasRef.current?.addNode(node);
    },
    [commitGraph],
  );

  const patchNode = useCallback(
    (nodeId: string, patch: Partial<Pick<BoardNodeDTO, "x" | "y" | "width" | "height" | "text">>) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      commitGraph(
        currentNodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)),
        currentEdges,
      );
    },
    [commitGraph],
  );

  const connect = useCallback(
    (source: string, target: string, fromSide?: string, toSide?: string) => {
      if (source === target) return;
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      if (
        currentEdges.some(
          (edge) => edge.source_node_id === source && edge.target_node_id === target,
        )
      ) {
        return;
      }
      const edge: BoardEdgeDTO = {
        id: crypto.randomUUID(),
        source_node_id: source,
        target_node_id: target,
        from_side: (fromSide as BoardEdgeSide | undefined) ?? "right",
        to_side: (toSide as BoardEdgeSide | undefined) ?? "left",
        from_end: "none",
        to_end: "arrow",
      };
      commitGraph(currentNodes, [...currentEdges, edge]);
      canvasRef.current?.addEdge(edge);
    },
    [commitGraph],
  );

  const removeNode = useCallback(
    (nodeId: string) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const nextNodes = currentNodes.filter((node) => node.id !== nodeId);
      const nextEdges = currentEdges.filter(
        (edge) => edge.source_node_id !== nodeId && edge.target_node_id !== nodeId,
      );
      commitGraph(nextNodes, nextEdges);
      if (mode === "list") {
        canvasRef.current?.replaceGraph(nextNodes, nextEdges);
      }
    },
    [commitGraph, mode],
  );

  const removeEdge = useCallback(
    (edgeId: string) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      commitGraph(
        currentNodes,
        currentEdges.filter((edge) => edge.id !== edgeId),
      );
    },
    [commitGraph],
  );

  const importAssets = useCallback(
    (assets: AssetDTO[]) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      let index = currentNodes.length;
      const nextNodes = [...currentNodes];
      for (const asset of assets) {
        if (nextNodes.some((node) => node.asset?.id === asset.id)) continue;
        const nodeType: BoardNodeType = asset.kind === "link" ? "link" : "file";
        const size = defaultSize(nodeType);
        nextNodes.push({
          id: crypto.randomUUID(),
          type: nodeType,
          asset: assetSummary(asset),
          x: (index % 5) * 240,
          y: Math.floor(index / 5) * 200,
          width: size.width,
          height: size.height,
          z: index,
        });
        index += 1;
      }
      if (nextNodes.length === currentNodes.length) return;
      commitGraph(nextNodes, currentEdges);
      canvasRef.current?.replaceGraph(nextNodes, currentEdges);
    },
    [commitGraph],
  );

  const renameMutation = useMutation({
    mutationFn: async (name: string) => {
      await flushSave();
      return boardsApi.update(boardId, { name });
    },
    onSuccess: (board) => {
      setRenaming(false);
      setError(null);
      queryClient.setQueryData<BoardDetailDTO>(queryKeys.boardDetail(boardId), (previous) =>
        previous ? { ...previous, board } : previous,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const existingAssetIds = useMemo(
    () =>
      new Set(
        nodes.map((node) => node.asset?.id).filter((id): id is string => Boolean(id)),
      ),
    [nodes],
  );

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {" "}{translate("加载画布…")}{" "}</div>
    );
  }

  if (detailQuery.error || !detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-xs text-destructive">
          {describeError(detailQuery.error) || translate("画布不存在")}
        </p>
        <Button variant="outline" size="sm" onClick={() => navigate(paths.root)}>
          {" "}{translate("返回素材库")}{" "}</Button>
      </div>
    );
  }

  const board = detail.board;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={translate("返回素材库")}
          title={translate("返回素材库")}
          onClick={() => navigate(paths.root)}
        >
          <ArrowLeft className="size-4" aria-hidden />
        </Button>

        {renaming ? (
          <div className="flex min-w-0 items-center gap-1">
            <input
              autoFocus
              value={draftName}
              aria-label={translate("画布名称")}
              onChange={(event) => setDraftName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && draftName.trim()) {
                  renameMutation.mutate(draftName.trim());
                }
                if (event.key === "Escape") {
                  setRenaming(false);
                }
              }}
              className="h-7 w-48 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring"
            />
            <Button
              size="sm"
              className="h-7"
              disabled={!draftName.trim() || renameMutation.isPending}
              onClick={() => renameMutation.mutate(draftName.trim())}
            >
              {" "}{translate("保存")}{" "}</Button>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => setRenaming(false)}>
              {" "}{translate("取消")}{" "}</Button>
          </div>
        ) : (
          <button
            type="button"
            className="group flex min-w-0 items-center gap-1.5"
            title={translate("点击重命名")}
            onClick={() => {
              setDraftName(board.name);
              setRenaming(true);
            }}
          >
            <h1 className="truncate text-[15px] font-semibold tracking-tight">{board.name}</h1>
            <Pencil
              className="size-3 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100"
              aria-hidden
            />
          </button>
        )}

        <span className="text-[11px] text-muted-foreground">{itemCount(nodes)} {" "}{translate("个节点")}</span>

        <div className="ml-auto flex items-center gap-2">
          <div
            className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/60 p-0.5"
            role="group"
            aria-label={translate("视图切换")}
          >
            <button
              type="button"
              aria-label={translate("画布视图")}
              aria-pressed={mode === "canvas"}
              title={translate("画布视图")}
              onClick={() => setMode("canvas")}
              className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                mode === "canvas"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <LayoutGrid className="size-3.5" aria-hidden />
            </button>
            <button
              type="button"
              aria-label={translate("列表视图")}
              aria-pressed={mode === "list"}
              title={translate("列表视图")}
              onClick={() => setMode("list")}
              className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                mode === "list"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <List className="size-3.5" aria-hidden />
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            title={translate("在视口中央新建一张文本卡片")}
            onClick={() => {
              const position = canvasRef.current?.textPosition() ?? { x: 80, y: 80 };
              createText(position);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            {" "}{translate("卡片")}{" "}</Button>

          <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
            {" "}{translate("添加素材")}{" "}</Button>
        </div>
      </header>

      {error && (
        <div className="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/5 px-4 py-1.5 text-[11px] text-destructive">
          <span className="min-w-0 flex-1">{error}</span>
          <button
            type="button"
            aria-label={translate("关闭提示")}
            onClick={() => setError(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <Trash2 className="size-3" aria-hidden />
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {mode === "canvas" ? (
          <>
            <BoardCanvas
              ref={canvasRef}
              nodes={nodes}
              edges={edges}
              baseUrl={baseUrl}
              onCreateText={(x, y) => createText({ x, y })}
              onCommitText={(nodeId, text) => patchNode(nodeId, { text })}
              onMoveNode={(nodeId, x, y) => patchNode(nodeId, { x, y })}
              onResizeNode={(nodeId, width, height) => patchNode(nodeId, { width, height })}
              onConnect={(source, target, fromSide, toSide) =>
                connect(source, target, fromSide, toSide)
              }
              onRemoveNode={removeNode}
              onRemoveEdge={removeEdge}
            />
            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="rounded-lg border border-dashed border-border/80 bg-background/70 px-4 py-3 text-center">
                  <p className="text-xs font-medium">{translate("双击空白处写一张卡片")}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {" "}{translate("也可以点「添加素材」把已有素材放上来，再拖节点边缘的圆点连线。")}{" "}</p>
                </div>
              </div>
            )}
          </>
        ) : (
          <BoardListView nodes={nodes} baseUrl={baseUrl} onRemove={removeNode} />
        )}
      </div>

      <AddBoardAssetsDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        existingIds={existingAssetIds}
        onAdd={importAssets}
      />
    </div>
  );
}
