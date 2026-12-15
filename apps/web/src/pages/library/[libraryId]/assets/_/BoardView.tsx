import { translate } from "@/i18n";
import { useMemo, useRef, useState } from "react";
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
import type { BoardDetailDTO, BoardNodeDTO, UpdateBoardNodeRequest } from "@/api/types";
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
 * 所有写操作都**不回读详情**——回读会让画布重挂、视口被 `fitView` 重置。
 * 新建节点走 `addNode`、批量导入走 `replaceGraph` 就地更新；
 * 只有删除节点时才重取一次（列表视图要同步，画布已有本地状态不受影响）。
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

  const detailQuery = useQuery({
    queryKey: queryKeys.boardDetail(boardId),
    queryFn: () => boardsApi.detail(boardId),
  });
  const detail = detailQuery.data;

  const invalidateDetail = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.boardDetail(boardId) });

  /** 节点写操作（拖动 / 尺寸 / 正文）只静默落库，绝不重取详情。 */
  const updateNodeMutation = useMutation({
    mutationFn: (payload: { nodeId: string; patch: UpdateBoardNodeRequest }) =>
      boardsApi.updateNode(boardId, payload.nodeId, payload.patch),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.boards() }),
    onError: (cause) => setError(describeError(cause)),
  });

  /** 双击空白新建文本卡片：成功后直接插进画布，视口不动。 */
  const createTextMutation = useMutation({
    mutationFn: (position: { x: number; y: number }) =>
      boardsApi.createNode(boardId, {
        type: "text",
        text: "",
        x: position.x,
        y: position.y,
      }),
    onSuccess: (node) => {
      canvasRef.current?.addNode(node);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const connectMutation = useMutation({
    mutationFn: (payload: {
      source: string;
      target: string;
      fromSide?: string;
      toSide?: string;
    }) =>
      boardsApi.createEdge(boardId, {
        source_node_id: payload.source,
        target_node_id: payload.target,
        from_side: payload.fromSide as never,
        to_side: payload.toSide as never,
      }),
    onSuccess: (edge) => canvasRef.current?.addEdge(edge),
    onError: (cause) => setError(describeError(cause)),
  });

  const removeNodeMutation = useMutation({
    mutationFn: (nodeId: string) => boardsApi.removeNode(boardId, nodeId),
    onSuccess: () => {
      void invalidateDetail();
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const removeEdgeMutation = useMutation({
    mutationFn: (edgeId: string) => boardsApi.removeEdge(boardId, edgeId),
    onError: (cause) => setError(describeError(cause)),
  });

  const renameMutation = useMutation({
    mutationFn: (name: string) => boardsApi.update(boardId, { name }),
    onSuccess: () => {
      setRenaming(false);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
      void invalidateDetail();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const existingAssetIds = useMemo(
    () =>
      new Set(
        detail?.nodes
          .map((node) => node.asset?.id)
          .filter((id): id is string => Boolean(id)) ?? [],
      ),
    [detail],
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

        <span className="text-[11px] text-muted-foreground">{board.item_count} {" "}{translate("个节点")}</span>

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
            disabled={createTextMutation.isPending}
            onClick={() => {
              const position = canvasRef.current?.textPosition() ?? { x: 80, y: 80 };
              createTextMutation.mutate(position);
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
              nodes={detail.nodes}
              edges={detail.edges}
              baseUrl={baseUrl}
              onCreateText={(x, y) => createTextMutation.mutate({ x, y })}
              onCommitText={(nodeId, text) =>
                updateNodeMutation.mutate({ nodeId, patch: { text } })
              }
              onMoveNode={(nodeId, x, y) =>
                updateNodeMutation.mutate({ nodeId, patch: { x, y } })
              }
              onResizeNode={(nodeId, width, height) =>
                updateNodeMutation.mutate({ nodeId, patch: { width, height } })
              }
              onConnect={(source, target, fromSide, toSide) =>
                connectMutation.mutate({ source, target, fromSide, toSide })
              }
              onRemoveNode={(nodeId) => removeNodeMutation.mutate(nodeId)}
              onRemoveEdge={(edgeId) => removeEdgeMutation.mutate(edgeId)}
            />
            {detail.nodes.length === 0 && (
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
          <BoardListView
            nodes={detail.nodes}
            baseUrl={baseUrl}
            onRemove={(nodeId) => removeNodeMutation.mutate(nodeId)}
          />
        )}
      </div>

      <AddBoardAssetsDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        boardId={boardId}
        existingIds={existingAssetIds}
        onAdded={(next: BoardDetailDTO) => {
          canvasRef.current?.replaceGraph(next.nodes, next.edges);
          queryClient.setQueryData(queryKeys.boardDetail(boardId), next);
          void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
        }}
      />
    </div>
  );
}
