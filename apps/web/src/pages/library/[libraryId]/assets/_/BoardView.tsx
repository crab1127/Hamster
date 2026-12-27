import { translate } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Download,
  Eye,
  FileText,
  Globe2,
  Grid3X3,
  LayoutGrid,
  List,
  Loader2,
  Magnet,
  PanelLeft,
  Pencil,
  Plus,
  Redo2,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { assetsApi, boardsApi, importApi, searchApi, webAssetsApi } from "@/api/assets";
import type {
  AssetDTO,
  BoardDetailDTO,
  BoardEdgeDTO,
  BoardEdgeSide,
  BoardNodeDTO,
  BoardNodeType,
  BoardPoint,
} from "@/api/types";
import type { Viewport } from "@xyflow/react";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import { queryKeys } from "./hooks";
import { BoardCanvas, type BoardCanvasHandle, type BoardIngest } from "./BoardCanvas";
import { BoardToolbar } from "./BoardToolbar";
import { BoardPropertyBar, type BoardAlignMode } from "./BoardPropertyBar";
import { BoardAssetDrawer } from "./BoardAssetDrawer";
import { BoardLinkDialog } from "./BoardLinkDialog";
import { BoardNodeModal } from "./BoardNodeModal";
import { useBoardHistory, type BoardGraph } from "./useBoardHistory";
import { useBoardNativeDrop } from "./useBoardNativeDrop";
import { useScanContext } from "./ScanProvider";
import { exportBoardPng } from "./exportBoardPng";
import {
  anchorPoint,
  arrangePatches,
  assetSummary,
  clampSize,
  defaultSize,
  itemCount,
  nextZ,
  placementPositions,
  saveLastBoardId,
  snapArrowPoint,
  toContent,
  visibleListNodes,
  type BoardSelection,
  type BoardShapeKind,
  type BoardTool,
} from "./boardUtils";
import { useAssetsPaths } from "@assets/_paths";
import { describeError } from "@/lib/errors";

interface BoardViewProps {
  boardId: string;
}

type BoardViewMode = "canvas" | "list";
type SaveState = "idle" | "saving" | "saved" | "error";

const SAVE_DEBOUNCE_MS = 400;
const EMPTY_SELECTION: BoardSelection = { nodeIds: [], edgeIds: [] };

function viewportKey(boardId: string): string {
  return `hdm.board.viewport.${boardId}`;
}

function loadViewport(boardId: string): Viewport | undefined {
  try {
    const raw = localStorage.getItem(viewportKey(boardId));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as Viewport).x === "number" &&
      typeof (parsed as Viewport).y === "number" &&
      typeof (parsed as Viewport).zoom === "number"
    ) {
      return parsed as Viewport;
    }
  } catch {
    // 损坏的本地视口直接回落自适应
  }
  return undefined;
}

/** 列表里每行右侧的类型角标。 */
function nodeIcon(node: BoardNodeDTO) {
  const className = "size-3.5 shrink-0 text-muted-foreground";
  if (node.type === "text") return <FileText className={className} aria-hidden />;
  if (node.type === "link") return <Globe2 className={className} aria-hidden />;
  if (node.type === "group" || node.type === "shape")
    return <Square className={className} aria-hidden />;
  return <FileText className={className} aria-hidden />;
}

/** 列表视图里的标题：text 用正文，其余用文件名。 */
function nodeTitle(node: BoardNodeDTO): string {
  if (node.type === "text") {
    const text = (node.text ?? "").trim();
    return text.length > 0 ? text : translate("空白卡片");
  }
  if (node.type === "group") return node.text?.trim() || translate("分组");
  if (node.type === "shape") return node.text?.trim() || translate("形状");
  return node.asset?.file_name ?? translate("素材已删除");
}

function nodeSubtitle(node: BoardNodeDTO): string {
  if (node.type === "text") return translate("文本卡片");
  if (node.type === "group") return translate("分组");
  if (node.type === "shape") return translate("形状");
  if (node.type === "link") return translate("链接");
  return node.asset?.extension ?? translate("文件");
}

/** 列表视图：画布的「目录」，快速定位与删除，不承担排序编辑。 */
function BoardListView({
  nodes,
  baseUrl,
  onLocate,
  onRemove,
}: {
  nodes: BoardNodeDTO[];
  baseUrl?: string;
  onLocate: (nodeId: string) => void;
  onRemove: (nodeId: string) => void;
}) {
  const items = visibleListNodes(nodes);
  if (items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-xs text-muted-foreground">{translate("画布还是空的。")}</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto px-5 py-3">
      <ul className="divide-y divide-border/70">
        {items.map((node) => (
          <li key={node.id} className="flex items-center gap-3 py-2">
            <button
              type="button"
              className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted"
              title={translate("定位到画布")}
              onClick={() => onLocate(node.id)}
            >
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
            </button>
            <button
              type="button"
              className="min-w-0 flex-1 text-left"
              onClick={() => onLocate(node.id)}
            >
              <p className="truncate text-xs font-medium" title={nodeTitle(node)}>
                {nodeTitle(node)}
              </p>
              <p className="text-[10px] text-muted-foreground">
                {nodeSubtitle(node)}
                {node.type === "file" && node.asset?.width && node.asset.height
                  ? ` · ${node.asset.width}×${node.asset.height}`
                  : ""}
              </p>
            </button>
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
 * 节点/边在本地维护，节流 `PATCH content` 落库；不回读详情，避免 `fitView` 重置视口。
 */
export function BoardView({ boardId }: BoardViewProps) {
  const baseUrl = useApiBaseUrl();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const paths = useAssetsPaths();
  const canvasRef = useRef<BoardCanvasHandle>(null);
  const history = useBoardHistory();
  const { scanning, startScan, status: scanStatus } = useScanContext();
  const pendingNativeDropRef = useRef<{
    paths: string[];
    point: BoardPoint;
    startedAt: string;
  } | null>(null);

  const [mode, setMode] = useState<BoardViewMode>("canvas");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [nodes, setNodes] = useState<BoardNodeDTO[]>([]);
  const [edges, setEdges] = useState<BoardEdgeDTO[]>([]);
  const [tool, setTool] = useState<BoardTool>("select");
  const [shapeKind, setShapeKind] = useState<BoardShapeKind>("rect");
  const [selection, setSelection] = useState<BoardSelection>(EMPTY_SELECTION);
  const [snapToGrid, setSnapToGrid] = useState(false);
  const [snapToObjects, setSnapToObjects] = useState(true);
  const [readOnly, setReadOnly] = useState(false);
  const [initialViewport] = useState<Viewport | undefined>(() =>
    loadViewport(boardId),
  );
  const pendingFocusRef = useRef<string | null>(null);

  const seededFor = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graphRef = useRef<BoardGraph>({ nodes, edges });
  const dirtyRef = useRef(false);

  const detailQuery = useQuery({
    queryKey: queryKeys.boardDetail(boardId),
    queryFn: () => boardsApi.detail(boardId),
  });
  const detail = detailQuery.data;

  useEffect(() => {
    if (!detail || seededFor.current === boardId) return;
    seededFor.current = boardId;
    saveLastBoardId(boardId);
    setNodes(detail.nodes);
    setEdges(detail.edges);
    graphRef.current = { nodes: detail.nodes, edges: detail.edges };
    const focusId = searchParams.get("node");
    if (focusId && detail.nodes.some((node) => node.id === focusId)) {
      pendingFocusRef.current = focusId;
    }
  }, [boardId, detail, searchParams]);

  const persistContent = useCallback(
    async (nextNodes: BoardNodeDTO[], nextEdges: BoardEdgeDTO[]) => {
      setSaveState("saving");
      try {
        const board = await boardsApi.update(boardId, {
          content: toContent(nextNodes, nextEdges),
        });
        dirtyRef.current = false;
        setSaveState("saved");
        setError(null);
        queryClient.setQueryData<BoardDetailDTO>(queryKeys.boardDetail(boardId), (previous) =>
          previous
            ? { ...previous, board, nodes: nextNodes, edges: nextEdges }
            : { board, nodes: nextNodes, edges: nextEdges },
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
      } catch (cause) {
        setSaveState("error");
        setError(describeError(cause));
      }
    },
    [boardId, queryClient],
  );

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState("saving");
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

  /** 统一图变更入口：记录撤销快照 → 更新本地态与缓存 → 同步画布 → 节流落盘。 */
  const applyGraph = useCallback(
    (
      nextNodes: BoardNodeDTO[],
      nextEdges: BoardEdgeDTO[],
      options?: { record?: boolean; sync?: boolean },
    ) => {
      if (options?.record !== false) history.record(graphRef.current);
      setNodes(nextNodes);
      setEdges(nextEdges);
      graphRef.current = { nodes: nextNodes, edges: nextEdges };
      patchCache(nextNodes, nextEdges);
      scheduleSave();
      if (options?.sync !== false) {
        canvasRef.current?.replaceGraph(nextNodes, nextEdges);
      }
    },
    [history, patchCache, scheduleSave],
  );

  const handleViewportChange = useCallback(
    (viewport: Viewport) => {
      try {
        localStorage.setItem(viewportKey(boardId), JSON.stringify(viewport));
      } catch {
        // 隐私模式下 localStorage 不可用时静默降级
      }
    },
    [boardId],
  );

  const createText = useCallback(
    (x: number, y: number, variant = "card", content = "") => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const size = defaultSize("text", undefined, variant);
      const node: BoardNodeDTO = {
        id: crypto.randomUUID(),
        type: "text",
        text: content,
        variant,
        x: Math.round(x),
        y: Math.round(y),
        width: size.width,
        height: size.height,
        z: nextZ(currentNodes),
      };
      const nextNodes = [...currentNodes, node];
      applyGraph(nextNodes, currentEdges, { sync: false });
      canvasRef.current?.addNode(node);
    },
    [applyGraph],
  );

  const createShape = useCallback(
    (x: number, y: number, width: number, height: number, kind: BoardShapeKind) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const node: BoardNodeDTO = {
        id: crypto.randomUUID(),
        type: "shape",
        shape_kind: kind,
        text: "",
        color: "3",
        x: Math.round(x),
        y: Math.round(y),
        width,
        height,
        z: nextZ(currentNodes),
      };
      applyGraph([...currentNodes, node], currentEdges);
    },
    [applyGraph],
  );

  const createGroup = useCallback(
    (x: number, y: number, width: number, height: number) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const node: BoardNodeDTO = {
        id: crypto.randomUUID(),
        type: "group",
        text: "",
        x: Math.round(x),
        y: Math.round(y),
        width,
        height,
        z: nextZ(currentNodes),
      };
      applyGraph([...currentNodes, node], currentEdges);
    },
    [applyGraph],
  );

  const createFreeArrow = useCallback(
    (from: BoardPoint, to: BoardPoint) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const startSnap = snapArrowPoint(from, currentNodes);
      const endSnap = snapArrowPoint(to, currentNodes);
      const edge: BoardEdgeDTO = {
        id: crypto.randomUUID(),
        kind: "arrow",
        source_node_id: startSnap?.nodeId,
        from_side: startSnap?.side,
        from_point: startSnap?.point ?? from,
        target_node_id: endSnap?.nodeId,
        to_side: endSnap?.side,
        to_point: endSnap?.point ?? to,
        style: "straight",
        from_end: "none",
        to_end: "arrow",
        stroke_width: 2,
      };
      applyGraph(currentNodes, [...currentEdges, edge]);
    },
    [applyGraph],
  );

  const createAssetNodes = useCallback(
    (assets: AssetDTO[], center?: BoardPoint) => {
      if (assets.length === 0) return;
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const target = center ?? canvasRef.current?.textPosition() ?? { x: 0, y: 0 };
      const firstSize = defaultSize(assets[0]?.kind === "link" ? "link" : "file");
      // 单个素材落在指针/视口中心；多个素材按视口避让网格排布。
      const positions =
        assets.length === 1
          ? [
              {
                x: Math.round(target.x - firstSize.width / 2),
                y: Math.round(target.y - firstSize.height / 2),
              },
            ]
          : placementPositions(assets.length, target, currentNodes, firstSize);
      const nextNodes = [...currentNodes];
      let z = nextZ(currentNodes);
      for (let i = 0; i < assets.length; i += 1) {
        const asset = assets[i];
        const nodeType: BoardNodeType = asset.kind === "link" ? "link" : "file";
        const size = defaultSize(nodeType);
        nextNodes.push({
          id: crypto.randomUUID(),
          type: nodeType,
          asset: assetSummary(asset),
          x: positions[i].x,
          y: positions[i].y,
          width: size.width,
          height: size.height,
          z: z + i,
        });
      }
      applyGraph(nextNodes, currentEdges);
      // 新增后聚焦最后一个节点，避免用户找不到新落位。
      canvasRef.current?.focusNode(nextNodes[nextNodes.length - 1].id);
    },
    [applyGraph],
  );

  const createLinkNode = useCallback(
    async (url: string, title?: string) => {
      const { asset } = await webAssetsApi.createLink({
        url,
        ...(title ? { title } : {}),
      });
      createAssetNodes([asset]);
    },
    [createAssetNodes],
  );

  const ingestScreenshot = useCallback(
    async (blob: Blob, point: BoardPoint) => {
      const { asset } = await webAssetsApi.createScreenshot(blob, {
        kind: "region",
        title: translate("画布粘贴"),
      });
      createAssetNodes([asset], point);
    },
    [createAssetNodes],
  );

  const ingestUrl = useCallback(
    async (url: string, point: BoardPoint) => {
      const pathname = new URL(url).pathname.toLowerCase();
      if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/.test(pathname)) {
        const imported = await importApi.fromUrl({ url });
        const asset = await assetsApi.get(imported.asset_id);
        createAssetNodes([asset], point);
      } else {
        const { asset } = await webAssetsApi.createLink({ url });
        createAssetNodes([asset], point);
      }
    },
    [createAssetNodes],
  );

  const handleIngest = useCallback(
    (payload: BoardIngest) => {
      const run = async () => {
        switch (payload.kind) {
          case "assets": {
            const assets = await Promise.all(
              payload.assetIds.map((id) => assetsApi.get(id)),
            );
            createAssetNodes(assets, payload.point);
            break;
          }
          case "text":
            createText(payload.point.x, payload.point.y, "card", payload.text);
            break;
          case "image":
            await ingestScreenshot(payload.blob, payload.point);
            break;
          case "url":
            await ingestUrl(payload.url, payload.point);
            break;
          case "files": {
            const images = payload.files.filter((file) => file.type === "image/png");
            if (images.length > 0) {
              for (const file of images) {
                await ingestScreenshot(file, payload.point);
              }
            }
            if (images.length < payload.files.length) {
              setError(
                translate("浏览器预览读不到本地文件路径，拖入本地文件请在桌面端使用"),
              );
            }
            break;
          }
        }
      };
      void run().catch((cause: unknown) => setError(describeError(cause)));
    },
    [createAssetNodes, createText, ingestScreenshot, ingestUrl],
  );

  const handleNativeDrop = useCallback(
    (paths: string[], client: BoardPoint) => {
      if (readOnly) return;
      if (scanning) {
        setError(translate("已有扫描在进行中，等当前扫描结束后再拖入"));
        return;
      }
      pendingNativeDropRef.current = {
        paths,
        point: canvasRef.current?.flowFromClient(client) ?? { x: 0, y: 0 },
        startedAt: new Date().toISOString(),
      };
      void startScan(paths, "auto").then((accepted) => {
        if (!accepted) {
          pendingNativeDropRef.current = null;
          setError(translate("文件入库失败"));
        }
      });
    },
    [readOnly, scanning, startScan],
  );
  useBoardNativeDrop(handleNativeDrop);

  // 扫描完成后按路径把新入库的素材落到当初拖放的位置。
  useEffect(() => {
    const pending = pendingNativeDropRef.current;
    if (!pending || !scanStatus || scanStatus.state === "running") return;
    pendingNativeDropRef.current = null;
    const norm = (value: string) =>
      value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
    void (async () => {
      if (scanStatus.state !== "done") {
        setError(scanStatus.error || translate("文件入库失败"));
        return;
      }
      const found = new Map<string, AssetDTO>();
      for (const raw of pending.paths) {
        const clean = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
        if (!clean) continue;
        const slash = clean.lastIndexOf("/");
        const parent = slash >= 0 ? clean.slice(0, slash) : undefined;
        const result = await searchApi.search({
          ...(parent ? { path_prefix: parent } : {}),
          page: 1,
          page_size: 200,
        });
        for (const asset of result.items) {
          if (
            norm(asset.file_path) === norm(clean) ||
            asset.created_at >= pending.startedAt
          ) {
            found.set(asset.id, asset);
          }
        }
      }
      if (found.size > 0) createAssetNodes([...found.values()], pending.point);
    })().catch((cause: unknown) => setError(describeError(cause)));
  }, [scanStatus, createAssetNodes]);

  useEffect(() => {
    if (mode !== "canvas" || readOnly) return;
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA")
      ) {
        return;
      }
      const point =
        canvasRef.current?.lastPointer() ??
        canvasRef.current?.textPosition() ?? { x: 0, y: 0 };
      const imageItem = Array.from(event.clipboardData?.items ?? []).find(
        (item) => item.type === "image/png",
      );
      const blob = imageItem?.getAsFile();
      if (blob) {
        event.preventDefault();
        handleIngest({ kind: "image", blob, point });
        return;
      }
      const text = event.clipboardData?.getData("text/plain")?.trim();
      if (text) {
        event.preventDefault();
        handleIngest({ kind: "text", text, point });
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [handleIngest, mode, readOnly]);

  const patchNode = useCallback(
    (nodeId: string, patch: Partial<BoardNodeDTO>) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      applyGraph(
        currentNodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)),
        currentEdges,
      );
    },
    [applyGraph],
  );

  const patchNodes = useCallback(
    (ids: string[], patch: Partial<BoardNodeDTO>) => {
      const target = new Set(ids);
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      applyGraph(
        currentNodes.map((node) => (target.has(node.id) ? { ...node, ...patch } : node)),
        currentEdges,
      );
    },
    [applyGraph],
  );

  const patchEdges = useCallback(
    (ids: string[], patch: Partial<BoardEdgeDTO>) => {
      const target = new Set(ids);
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      applyGraph(
        currentNodes,
        currentEdges.map((edge) => (target.has(edge.id) ? { ...edge, ...patch } : edge)),
      );
    },
    [applyGraph],
  );

  const commitEdgeLabel = useCallback(
    (edgeId: string, label: string | undefined) => {
      patchEdges([edgeId], { label });
    },
    [patchEdges],
  );

  const moveNodes = useCallback(
    (patches: { id: string; x: number; y: number }[]) => {
      const byId = new Map(patches.map((item) => [item.id, item]));
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      applyGraph(
        currentNodes.map((node) => {
          const patch = byId.get(node.id);
          return patch ? { ...node, x: patch.x, y: patch.y } : node;
        }),
        currentEdges,
      );
    },
    [applyGraph],
  );

  const resizeNode = useCallback(
    (nodeId: string, width: number, height: number) => {
      patchNode(nodeId, clampSize(width, height));
    },
    [patchNode],
  );

  const moveArrowPoint = useCallback(
    (edgeId: string, end: "from" | "to", point: BoardPoint) => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const snap = snapArrowPoint(point, currentNodes);
      applyGraph(
        currentNodes,
        currentEdges.map((edge) => {
          if (edge.id !== edgeId) return edge;
          if (end === "from") {
            return {
              ...edge,
              source_node_id: snap?.nodeId,
              from_side: snap?.side,
              from_point: snap?.point ?? point,
            };
          }
          return {
            ...edge,
            target_node_id: snap?.nodeId,
            to_side: snap?.side,
            to_point: snap?.point ?? point,
          };
        }),
      );
    },
    [applyGraph],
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
        kind: "edge",
        source_node_id: source,
        target_node_id: target,
        from_side: (fromSide as BoardEdgeSide | undefined) ?? "right",
        to_side: (toSide as BoardEdgeSide | undefined) ?? "left",
        from_end: "none",
        to_end: "arrow",
        stroke_width: 1.5,
      };
      applyGraph(currentNodes, [...currentEdges, edge]);
    },
    [applyGraph],
  );

  const removeNodes = useCallback(
    (ids: string[]) => {
      const target = new Set(ids);
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const byId = new Map(currentNodes.map((node) => [node.id, node]));
      // 吸附到已删节点的箭头端点退回坐标，其余端点与连线都保留。
      const nextEdges: BoardEdgeDTO[] = [];
      for (const edge of currentEdges) {
        let next = edge;
        if (edge.source_node_id && target.has(edge.source_node_id)) {
          const node = byId.get(edge.source_node_id);
          next = {
            ...next,
            source_node_id: undefined,
            from_side: undefined,
            from_point: node ? anchorPoint(node, edge.from_side) : (next.from_point ?? { x: 0, y: 0 }),
          };
        }
        if (next.target_node_id && target.has(next.target_node_id)) {
          const node = byId.get(next.target_node_id);
          next = {
            ...next,
            target_node_id: undefined,
            to_side: undefined,
            to_point: node ? anchorPoint(node, edge.to_side) : (next.to_point ?? { x: 0, y: 0 }),
          };
        }
        nextEdges.push(next);
      }
      applyGraph(
        currentNodes.filter((node) => !target.has(node.id)),
        nextEdges,
      );
      setSelection(EMPTY_SELECTION);
    },
    [applyGraph],
  );

  const removeEdges = useCallback(
    (ids: string[]) => {
      const target = new Set(ids);
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      applyGraph(
        currentNodes,
        currentEdges.filter((edge) => !target.has(edge.id)),
      );
      setSelection(EMPTY_SELECTION);
    },
    [applyGraph],
  );

  const deleteSelection = useCallback(() => {
    if (selection.nodeIds.length) removeNodes(selection.nodeIds);
    if (selection.edgeIds.length) removeEdges(selection.edgeIds);
  }, [selection, removeNodes, removeEdges]);

  const alignNodes = useCallback(
    (alignMode: BoardAlignMode, ids: string[]) => {
      const target = new Set(ids);
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const picked = currentNodes.filter((node) => target.has(node.id));
      if (picked.length < 2) return;
      if (
        alignMode === "arrange-row" ||
        alignMode === "arrange-column" ||
        alignMode === "arrange-grid"
      ) {
        const arranged = arrangePatches(
          picked,
          alignMode === "arrange-row"
            ? "row"
            : alignMode === "arrange-column"
              ? "column"
              : "grid",
        );
        if (!arranged) return;
        const arrangedById = new Map(arranged.map((item) => [item.id, item]));
        applyGraph(
          currentNodes.map((node) => {
            const next = arrangedById.get(node.id);
            return next ? { ...node, x: next.x, y: next.y } : node;
          }),
          currentEdges,
        );
        return;
      }
      const minX = Math.min(...picked.map((n) => n.x));
      const maxX = Math.max(...picked.map((n) => n.x + n.width));
      const minY = Math.min(...picked.map((n) => n.y));
      const maxY = Math.max(...picked.map((n) => n.y + n.height));
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      const sortedX = [...picked].sort((a, b) => a.x - b.x);
      const sortedY = [...picked].sort((a, b) => a.y - b.y);
      const patches = new Map<string, { x?: number; y?: number }>();
      picked.forEach((node) => patches.set(node.id, {}));
      const setX = (id: string, x: number) => {
        const current = patches.get(id);
        if (current) current.x = Math.round(x);
      };
      const setY = (id: string, y: number) => {
        const current = patches.get(id);
        if (current) current.y = Math.round(y);
      };
      switch (alignMode) {
        case "left":
          picked.forEach((n) => setX(n.id, minX));
          break;
        case "center-x":
          picked.forEach((n) => setX(n.id, centerX - n.width / 2));
          break;
        case "right":
          picked.forEach((n) => setX(n.id, maxX - n.width));
          break;
        case "top":
          picked.forEach((n) => setY(n.id, minY));
          break;
        case "center-y":
          picked.forEach((n) => setY(n.id, centerY - n.height / 2));
          break;
        case "bottom":
          picked.forEach((n) => setY(n.id, maxY - n.height));
          break;
        case "distribute-x": {
          const totalWidth = sortedX.reduce((sum, n) => sum + n.width, 0);
          const gap = (maxX - minX - totalWidth) / (sortedX.length - 1);
          let cursor = minX;
          sortedX.forEach((n) => {
            setX(n.id, cursor);
            cursor += n.width + gap;
          });
          break;
        }
        case "distribute-y": {
          const totalHeight = sortedY.reduce((sum, n) => sum + n.height, 0);
          const gap = (maxY - minY - totalHeight) / (sortedY.length - 1);
          let cursor = minY;
          sortedY.forEach((n) => {
            setY(n.id, cursor);
            cursor += n.height + gap;
          });
          break;
        }
      }
      applyGraph(
        currentNodes.map((node) => {
          const patch = patches.get(node.id);
          return patch?.x !== undefined || patch?.y !== undefined
            ? { ...node, x: patch.x ?? node.x, y: patch.y ?? node.y }
            : node;
        }),
        currentEdges,
      );
    },
    [applyGraph],
  );

  const zOrder = useCallback(
    (ids: string[], direction: "front" | "back") => {
      const { nodes: currentNodes, edges: currentEdges } = graphRef.current;
      const zs = currentNodes.map((n) => n.z);
      const next = direction === "front" ? Math.max(...zs, 0) + 1 : Math.min(...zs, 1) - 1;
      const target = new Set(ids);
      applyGraph(
        currentNodes.map((node) =>
          target.has(node.id) ? { ...node, z: next } : node,
        ),
        currentEdges,
      );
    },
    [applyGraph],
  );

  const undo = useCallback(() => {
    const previous = history.undo(graphRef.current);
    if (previous) applyGraph(previous.nodes, previous.edges, { record: false });
  }, [history, applyGraph]);

  const redo = useCallback(() => {
    const next = history.redo(graphRef.current);
    if (next) applyGraph(next.nodes, next.edges, { record: false });
  }, [history, applyGraph]);

  const locateNode = useCallback((nodeId: string) => {
    if (mode !== "canvas") {
      pendingFocusRef.current = nodeId;
      setMode("canvas");
      return;
    }
    canvasRef.current?.focusNode(nodeId);
  }, [mode]);

  useEffect(() => {
    if (mode === "canvas" && pendingFocusRef.current && nodes.length > 0) {
      const id = pendingFocusRef.current;
      pendingFocusRef.current = null;
      canvasRef.current?.focusNode(id);
    }
  }, [mode, nodes.length]);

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

  // 实例计数与首个节点映射：供素材抽屉显示「已放 N 处」与定位。
  const instanceCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of nodes) {
      const id = node.asset?.id;
      if (id) map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [nodes]);

  const followEdge = useCallback(
    (edgeId: string) => {
      const edge = graphRef.current.edges.find((item) => item.id === edgeId);
      if (edge?.target_node_id) locateNode(edge.target_node_id);
    },
    [locateNode],
  );

  const convertText = useCallback(
    (nodeId: string) => {
      const node = graphRef.current.nodes.find((item) => item.id === nodeId);
      if (!node || node.type !== "text" || !node.text?.trim()) return;
      void webAssetsApi
        .createText({ content: node.text.trim() })
        .then(({ asset }) => patchNode(nodeId, { type: "file", text: undefined, asset: assetSummary(asset) }))
        .catch((cause: unknown) => setError(describeError(cause)));
    },
    [patchNode],
  );

  const handleExport = useCallback(
    (privacy: boolean) => {
      void exportBoardPng({
        nodes: graphRef.current.nodes,
        edges: graphRef.current.edges,
        baseUrl,
        boardName: detail?.board.name ?? translate("画布"),
        privacy,
      }).catch((cause: unknown) => setError(describeError(cause)));
    },
    [baseUrl, detail?.board.name],
  );

  const firstNodeByAsset = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) {
      const id = node.asset?.id;
      if (id && !map.has(id)) map.set(id, node.id);
    }
    return map;
  }, [nodes]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA")
      ) {
        return;
      }
      // 放大弹窗/链接弹窗自行处理 Esc 与焦点，打开期间不响应画布快捷键。
      if (previewNodeId || linkDialogOpen) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (mod && event.key.toLowerCase() === "a" && mode === "canvas") {
        event.preventDefault();
        setSelection({ nodeIds: nodes.map((n) => n.id), edgeIds: [] });
        return;
      }
      if (mod && event.key === "0") {
        event.preventDefault();
        canvasRef.current?.fitView();
        return;
      }
      if (mod && event.key === "1") {
        event.preventDefault();
        canvasRef.current?.setZoom(1);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (!readOnly && (selection.nodeIds.length || selection.edgeIds.length)) {
          event.preventDefault();
          deleteSelection();
        }
        return;
      }
      if (event.key === "Escape") {
        setTool("select");
        setSelection(EMPTY_SELECTION);
        setDrawerOpen(false);
        return;
      }
      if (event.key === "/") {
        event.preventDefault();
        setDrawerOpen((previous) => !previous);
        return;
      }
      if (event.shiftKey && event.key === "2" && selection.nodeIds.length) {
        locateNode(selection.nodeIds[0]);
        return;
      }
      if (mod || event.altKey || mode !== "canvas" || readOnly) return;
      const key = event.key.toLowerCase();
      if (key === "v") setTool("select");
      else if (key === "h") setTool("pan");
      else if (key === "t") setTool("text");
      else if (key === "n") setTool("note");
      else if (key === "g") setTool("group");
      else if (key === "r") setTool("shape");
      else if (key === "a") setTool("free-arrow");
      else if (key === "l") setLinkDialogOpen(true);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [
    undo,
    redo,
    deleteSelection,
    locateNode,
    mode,
    readOnly,
    nodes,
    selection,
    previewNodeId,
    linkDialogOpen,
  ]);

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {translate("加载画布…")}</div>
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
  const previewNode = previewNodeId
    ? (nodes.find((node) => node.id === previewNodeId) ?? null)
    : null;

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
          <div className="flex min-w-0 gap-1">
            <input
              autoFocus
              value={draftName}
              aria-label={translate("画布名称")}
              onChange={(event) => setDraftName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && draftName.trim()) {
                  renameMutation.mutate(draftName.trim());
                }
                if (event.key === "Escape") setRenaming(false);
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

        <span className="text-[11px] text-muted-foreground">
          {itemCount(nodes)} {translate("个节点")}
        </span>
        <span
          className="flex items-center gap-1 text-[10px] text-muted-foreground"
          title={saveState === "error" ? translate("保存失败") : translate("保存状态")}
        >
          {saveState === "saving" ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : saveState === "error" ? (
            <AlertCircle className="size-3 text-destructive" aria-hidden />
          ) : saveState === "saved" ? (
            <Check className="size-3 text-primary" aria-hidden />
          ) : null}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={!history.canUndo}
            aria-label={translate("撤销")}
            title={`${translate("撤销")} (Ctrl+Z)`}
            onClick={undo}
          >
            <Undo2 className="size-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={!history.canRedo}
            aria-label={translate("重做")}
            title={`${translate("重做")} (Ctrl+Shift+Z)`}
            onClick={redo}
          >
            <Redo2 className="size-3.5" aria-hidden />
          </Button>

          <div className="mx-0.5 h-4 w-px bg-border" />

          <Button
            variant="ghost"
            size="icon-sm"
            aria-pressed={snapToGrid}
            aria-label={translate("对齐网格")}
            title={translate("对齐网格")}
            onClick={() => setSnapToGrid((previous) => !previous)}
            className={snapToGrid ? "bg-primary/15 text-primary" : "text-muted-foreground"}
          >
            <Grid3X3 className="size-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-pressed={snapToObjects}
            aria-label={translate("吸附物体")}
            title={translate("吸附物体")}
            onClick={() => setSnapToObjects((previous) => !previous)}
            className={snapToObjects ? "bg-primary/15 text-primary" : "text-muted-foreground"}
          >
            <Magnet className="size-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-pressed={readOnly}
            aria-label={translate("只读模式")}
            title={translate("只读模式")}
            onClick={() => setReadOnly((previous) => !previous)}
            className={readOnly ? "bg-primary/15 text-primary" : "text-muted-foreground"}
          >
            <Eye className="size-3.5" aria-hidden />
          </Button>

          <div className="mx-0.5 h-4 w-px bg-border" />

          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("导出 PNG")}
            title={translate("导出 PNG（按住 Alt 隐藏文字）")}
            onClick={(event) => handleExport(event.altKey)}
          >
            <Download className="size-3.5" aria-hidden />
          </Button>

          <Button
            variant={drawerOpen ? "secondary" : "outline"}
            size="sm"
            title={`${translate("素材抽屉")} (/)`}
            onClick={() => setDrawerOpen((previous) => !previous)}
          >
            <PanelLeft className="size-3.5" aria-hidden />
            {" "}{translate("素材")}{" "}</Button>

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
            disabled={readOnly}
            title={translate("在视口中央新建一张文本卡片")}
            onClick={() => {
              const position = canvasRef.current?.textPosition() ?? { x: 80, y: 80 };
              createText(position.x, position.y, "card");
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            {" "}{translate("卡片")}{" "}</Button>
        </div>
      </header>

      {error && (
        <div className="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/5 px-4 py-1.5 text-[11px] text-destructive">
          <p className="min-w-0 flex-1">{error}</p>
          {saveState === "error" && (
            <Button
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-[10px]"
              onClick={() => void flushSave()}
            >
              {translate("重试保存")}
            </Button>
          )}
          <button
            type="button"
            aria-label={translate("关闭提示")}
            onClick={() => setError(null)}
          >
            <Trash2 className="size-3" aria-hidden />
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <BoardAssetDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          instanceCounts={instanceCounts}
          firstNodeByAsset={firstNodeByAsset}
          onAdd={(assets) => createAssetNodes(assets)}
          onLocate={locateNode}
        />

        {mode === "canvas" ? (
          <div className="relative min-h-0 min-w-0 flex-1">
            <BoardCanvas
              key={boardId}
              ref={canvasRef}
              nodes={nodes}
              edges={edges}
              baseUrl={baseUrl}
              tool={tool}
              shapeKind={shapeKind}
              snapToGrid={snapToGrid}
              snapToObjects={snapToObjects}
              readOnly={readOnly}
              initialViewport={initialViewport}
              onCreateText={createText}
              onCreateShape={createShape}
              onCreateGroup={createGroup}
              onCreateFreeArrow={createFreeArrow}
              onCommitText={(nodeId, text) => patchNode(nodeId, { text })}
              onCommitEdgeLabel={commitEdgeLabel}
              onPreviewNode={setPreviewNodeId}
              onMoveNodes={moveNodes}
              onResizeNode={resizeNode}
              onConnect={connect}
              onMoveArrowPoint={moveArrowPoint}
              onSelectionChange={setSelection}
              onViewportChange={handleViewportChange}
              onIngest={handleIngest}
              onToolDone={() => setTool("select")}
              propertyBar={
                <BoardPropertyBar
                  selection={selection}
                  nodes={nodes}
                  edges={edges}
                  readOnly={readOnly}
                  onPatchNodes={patchNodes}
                  onPatchEdges={patchEdges}
                  onAlign={alignNodes}
                  onZOrder={zOrder}
                  onFollowEdge={followEdge}
                  onConvertText={convertText}
                  onDelete={deleteSelection}
                />
              }
            />
            <BoardToolbar
              tool={tool}
              shapeKind={shapeKind}
              readOnly={readOnly}
              assetsOpen={drawerOpen}
              onToolChange={setTool}
              onShapeKindChange={setShapeKind}
              onOpenAssets={() => setDrawerOpen((previous) => !previous)}
              onAddLink={() => setLinkDialogOpen(true)}
            />
            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="rounded-lg border border-dashed border-border/80 bg-background/70 px-4 py-3 text-center">
                  <p className="text-xs font-medium">{translate("双击空白处写一张卡片")}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {" "}{translate("也可以按 / 打开素材抽屉，把素材拖到画布上。")}{" "}</p>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="min-h-0 min-w-0 flex-1">
            <BoardListView
              nodes={nodes}
              baseUrl={baseUrl}
              onLocate={locateNode}
              onRemove={(nodeId) => removeNodes([nodeId])}
            />
          </div>
        )}
      </div>

      {previewNode && (
        <BoardNodeModal
          key={previewNode.id}
          node={previewNode}
          baseUrl={baseUrl}
          readOnly={readOnly}
          onClose={() => setPreviewNodeId(null)}
          onSaveText={(nodeId, text) => patchNode(nodeId, { text })}
        />
      )}
      {linkDialogOpen && (
        <BoardLinkDialog
          onClose={() => setLinkDialogOpen(false)}
          onCreate={createLinkNode}
        />
      )}
    </div>
  );
}
