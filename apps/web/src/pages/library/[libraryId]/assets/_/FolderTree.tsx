import { translate } from "@/i18n";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  type SortingStrategy,
} from "@dnd-kit/sortable";
import {
  ChevronDown,
  ChevronsDownUp,
  ChevronUp,
  CornerDownRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@hdm/ui/components/alert-dialog";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@hdm/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@hdm/ui/components/dropdown-menu";
import { toast } from "@hdm/ui/components/toast";
import { virtualFoldersApi, watchRootsApi } from "@/api/assets";
import { ApiError } from "@/api/client";
import type {
  VirtualFolderNodeDTO,
  VirtualFolderTreeDTO,
  WatchRootDTO,
  WatchSubfolderDTO,
} from "@/api/types";
import { useScanContext } from "@assets/_/ScanProvider";
import { queryKeys, useVirtualFolderTree, useWatchRoots } from "@assets/_/hooks";
import { useAssetsUiStore } from "@assets/_/selectionStore";
import { describeError } from "@/lib/errors";
import { folderDisplayName, useAssetsPaths } from "@assets/_paths";
import {
  HDM_ASSET_IDS_MIME,
  findVirtualFolder,
  flattenVirtualFolders,
  insertVirtualFolder,
  moveVirtualFolder,
  parseAssetIdsTransfer,
  removeVirtualSubtree,
  renameVirtualFolder,
} from "./virtualFolderTree";
import { Tree, type TreeRenderContext } from "./tree/Tree";
import { TreeRow } from "./tree/TreeRow";
import { RenameInput } from "./tree/RenameInput";

/** 多出来的「新建」占位行：让输入框直接长在目标层级上，而不是弹一个表单。 */
const DRAFT_KEY = "__new_folder__";

/** 归一化相对子路径，统一用 `/`，去掉首尾分隔符。 */
function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** 收集某虚拟节点及其全部子孙 id，用于禁止「移到自己/子孙下」与菜单过滤。 */
function collectSubtreeIds(nodes: VirtualFolderNodeDTO[], rootId: string): Set<string> {
  const ids = new Set<string>();
  const walk = (list: VirtualFolderNodeDTO[], inside: boolean) => {
    for (const node of list) {
      const hit = inside || node.id === rootId;
      if (hit) {
        ids.add(node.id);
      }
      walk(node.children, hit);
    }
  };
  walk(nodes, false);
  return ids;
}

/** 定位节点在树里的父级、同级列表与下标（同级已按服务端顺序给出）。 */
function locateSibling(
  nodes: VirtualFolderNodeDTO[],
  id: string,
  parent: VirtualFolderNodeDTO | null = null,
): { parent: VirtualFolderNodeDTO | null; siblings: VirtualFolderNodeDTO[]; index: number } | null {
  const index = nodes.findIndex((node) => node.id === id);
  if (index >= 0) {
    return { parent, siblings: nodes, index };
  }
  for (const node of nodes) {
    const nested = locateSibling(node.children, id, node);
    if (nested) {
      return nested;
    }
  }
  return null;
}

interface PhysicalRow {
  key: string;
  rootId: string;
  rel: string;
  label: string;
  hint: string;
  count?: number;
  isRoot: boolean;
}

/** 扁平化后的可见虚拟行：dnd-kit 的 SortableContext 需要一维 id 序列。 */
interface VisibleVirtualRow {
  id: string;
  kind: "folder" | "draft";
  node?: VirtualFolderNodeDTO;
  depth: number;
}

/** 只展开 expandedVirtual 中的节点，并保留当前层级的「新建」占位行。 */
function flattenVisibleVirtual(
  nodes: VirtualFolderNodeDTO[],
  expanded: ReadonlySet<string>,
  draft: { parentId: string | null } | null,
  depth = 0,
): VisibleVirtualRow[] {
  const out: VisibleVirtualRow[] = [];
  if (draft?.parentId === null && depth === 0) {
    out.push({ id: DRAFT_KEY, kind: "draft", depth });
  }
  for (const node of nodes) {
    out.push({ id: node.id, kind: "folder", node, depth });
    if (expanded.has(node.id)) {
      const children: VisibleVirtualRow[] = [];
      if (draft?.parentId === node.id) {
        children.push({ id: DRAFT_KEY, kind: "draft", depth: depth + 1 });
      }
      children.push(...flattenVisibleVirtual(node.children, expanded, null, depth + 1));
      out.push(...children);
    }
  }
  return out;
}

type DropZone = "before" | "inside" | "after";
interface VirtualDropTarget {
  overId: string;
  zone: DropZone;
}

/** 行内上/下 35% 为插入，中间 30% 才是嵌套；行间空隙与列表外一律按插入处理。 */
const ZONE_BEFORE_RATIO = 0.35;
const ZONE_AFTER_RATIO = 0.65;

/** 关闭排序位移动画：树同时支持插入与嵌套，行位移会让指针和指示条错位。 */
const noSortingStrategy: SortingStrategy = () => null;

/**
 * 按各行实时 DOM rect 判定落点，绕开 dnd-kit 拖拽起点的测量快照。
 * 结果附带 zone，供 onDragOver / onDragEnd 复用，保证指示条与实际落库一致。
 */
const virtualCollisionDetection: CollisionDetection = (args) => {
  const { active, droppableContainers, pointerCoordinates } = args;
  const banned = active.data.current?.banned as ReadonlySet<string> | undefined;

  // 键盘排序没有指针坐标：只做相邻插入，不触发嵌套。
  if (!pointerCoordinates) {
    const hits = closestCenter(args).filter((hit) => !banned?.has(String(hit.id)));
    const first = hits[0];
    if (!first) {
      return [];
    }
    const activeIndex = droppableContainers.findIndex((item) => item.id === active.id);
    const overIndex = droppableContainers.findIndex((item) => item.id === first.id);
    const zone: DropZone = overIndex > activeIndex ? "after" : "before";
    return [{ ...first, data: { zone } }];
  }

  const rows = droppableContainers
    .filter((container) => !banned?.has(String(container.id)))
    .map((container) => {
      const node = container.node.current;
      if (!node || container.disabled) {
        return null;
      }
      const rect = node.getBoundingClientRect();
      return { id: container.id, top: rect.top, bottom: rect.bottom, height: rect.height };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((a, b) => a.top - b.top);

  if (rows.length === 0) {
    return [];
  }

  const y = pointerCoordinates.y;
  const hit = rows.find((row) => y >= row.top && y <= row.bottom);
  if (hit) {
    const ratio = (y - hit.top) / Math.max(hit.height, 1);
    const zone: DropZone =
      ratio < ZONE_BEFORE_RATIO ? "before" : ratio > ZONE_AFTER_RATIO ? "after" : "inside";
    return [{ id: hit.id, data: { zone } }];
  }

  // 行间空隙或列表外：吸附到最近的行边缘，只做插入，绝不误判成「放进去」。
  let nearest: { id: (typeof rows)[number]["id"]; zone: DropZone; distance: number } | null = null;
  for (const row of rows) {
    const toTop = Math.abs(y - row.top);
    const toBottom = Math.abs(y - row.bottom);
    if (!nearest || toTop < nearest.distance) {
      nearest = { id: row.id, zone: "before", distance: toTop };
    }
    if (toBottom < nearest.distance) {
      nearest = { id: row.id, zone: "after", distance: toBottom };
    }
  }
  return nearest ? [{ id: nearest.id, data: { zone: nearest.zone } }] : [];
};

/** 指示条与最终落库共用碰撞检测产出的同一个 zone，杜绝“看到的是插入、落下变成嵌套”。 */
function readDropTarget(event: DragOverEvent | DragEndEvent): VirtualDropTarget | null {
  const collision = event.collisions?.[0];
  if (!collision || collision.id === event.active.id) {
    return null;
  }
  const zone = collision.data?.zone as DropZone | undefined;
  return zone ? { overId: String(collision.id), zone } : null;
}

function physicalKey(rootId: string, rel: string): string {
  return rel ? `${rootId}|${normalizeRel(rel)}` : rootId;
}

/** 懒加载的磁盘子目录层：展开后才请求，并继续递归同一种行。 */
function PhysicalChildren({
  rootId,
  rel,
  depth,
  expanded,
  onToggle,
  renderRow,
}: {
  rootId: string;
  rel: string;
  depth: number;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  renderRow: (row: PhysicalRow, ctx: TreeRenderContext) => ReactNode;
}) {
  const query = useQuery({
    queryKey: [...queryKeys.watchRoots(), "sub", rootId, rel],
    queryFn: () => watchRootsApi.subfolders(rootId, rel || undefined),
    staleTime: 30_000,
  });

  if (query.isLoading) {
    return <p className="px-2 py-1 text-[11px] text-muted-foreground">{translate("加载子目录…")}</p>;
  }
  if (query.error) {
    return <p className="px-2 py-1 text-[11px] text-destructive">{describeError(query.error)}</p>;
  }

  const items = query.data ?? [];
  if (items.length === 0) {
    return <p className="px-2 py-1 text-[11px] text-muted-foreground">{translate("无子目录")}</p>;
  }

  const rows: PhysicalRow[] = items.map((item: WatchSubfolderDTO) => {
    const childRel = rel ? `${normalizeRel(rel)}/${item.name}` : item.name;
    return {
      key: physicalKey(rootId, childRel),
      rootId,
      rel: childRel,
      label: item.name,
      hint: item.path_prefix,
      count: item.asset_count,
      isRoot: false,
    };
  });

  return (
    <Tree
      items={rows}
      getKey={(row) => row.key}
      getExpandable={() => true}
      depth={depth}
      expanded={expanded}
      onToggle={onToggle}
      renderRow={renderRow}
      renderChildren={(row) => (
        <PhysicalChildren
          rootId={rootId}
          rel={row.rel}
          depth={depth + 1}
          expanded={expanded}
          onToggle={onToggle}
          renderRow={renderRow}
        />
      )}
    />
  );
}

/** 每行右侧的 ⋯ 菜单壳：统一触发器与面板宽度。 */
function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(triggerProps) => (
          <button
            {...triggerProps}
            type="button"
            aria-label={label}
            className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
          </button>
        )}
      />
      <DropdownMenuContent align="end" style={{ width: 184, minWidth: 184 }}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 虚拟夹行的「折叠」两级菜单内容，右键与 ⋯ 共用一份文案。 */
function DropdownCollapseItems({
  onCollapseSelf,
  onCollapseAll,
}: {
  onCollapseSelf: () => void;
  onCollapseAll: () => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ChevronsDownUp className="size-3.5" aria-hidden />
        {" "}{translate("折叠")}{" "}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent style={{ width: 152, minWidth: 152 }}>
        <DropdownMenuItem onClick={onCollapseSelf}>{translate("折叠此项")}</DropdownMenuItem>
        <DropdownMenuItem onClick={onCollapseAll}>{translate("全部折叠")}</DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function ContextCollapseItems({
  onCollapseSelf,
  onCollapseAll,
}: {
  onCollapseSelf: () => void;
  onCollapseAll: () => void;
}) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <ChevronsDownUp className="size-3.5" aria-hidden />
        {" "}{translate("折叠")}{" "}</ContextMenuSubTrigger>
      <ContextMenuSubContent style={{ width: 152, minWidth: 152 }}>
        <ContextMenuItem onClick={onCollapseSelf}>{translate("折叠此项")}</ContextMenuItem>
        <ContextMenuItem onClick={onCollapseAll}>{translate("全部折叠")}</ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** 虚拟夹行：承载展开、拖入素材、dnd-kit 排序/嵌套、行内重命名、⋯ 菜单与右键菜单。 */
function VirtualFolderRow({
  node,
  depth,
  expanded,
  active,
  renaming,
  tree,
  dropActive,
  dropEdge,
  onToggle,
  onOpen,
  onCreateChild,
  onStartRename,
  onRenameCommit,
  onRenameCancel,
  onDelete,
  onMove,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onCollapseSelf,
  onCollapseAll,
  onDropAssets,
}: {
  node: VirtualFolderNodeDTO;
  depth: number;
  expanded: boolean;
  active: boolean;
  renaming: boolean;
  tree: VirtualFolderNodeDTO[];
  dropActive?: boolean;
  dropEdge?: "before" | "after";
  onToggle: () => void;
  onOpen: () => void;
  onCreateChild: () => void;
  onStartRename: () => void;
  onRenameCommit: (name: string) => void;
  onRenameCancel: () => void;
  onDelete: () => void;
  /** 换父级（菜单「移动到」/ 拖进行中间）。 */
  onMove: (folderId: string, parentId: string | null) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onCollapseSelf: () => void;
  onCollapseAll: () => void;
  onDropAssets: (assetIds: string[]) => void;
}) {
  const [assetDropActive, setAssetDropActive] = useState(false);
  const hasChildren = node.children.length > 0;

  const banned = useMemo(() => collectSubtreeIds(tree, node.id), [tree, node.id]);
  const moveTargets = useMemo(
    () => flattenVirtualFolders(tree).filter((item) => !banned.has(item.id)),
    [tree, banned],
  );

  // data.banned 供 collisionDetection 过滤自身与子孙，避免出现无效落点指示。
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({
    id: node.id,
    disabled: renaming,
    data: { banned },
  });

  /** 素材卡片仍走原生 HTML5 拖入归类；文件夹自身的排序/嵌套由 dnd-kit 接管。 */
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(HDM_ASSET_IDS_MIME)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setAssetDropActive(true);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const assetIds = parseAssetIdsTransfer(event.dataTransfer.getData(HDM_ASSET_IDS_MIME));
    setAssetDropActive(false);
    if (assetIds.length === 0) {
      return;
    }
    event.preventDefault();
    onDropAssets(assetIds);
  };

  const nestTarget = dropActive || assetDropActive;

  return (
    <TreeRow
      sortableRef={setNodeRef}
      sortableAttributes={attributes}
      sortableListeners={listeners}
      sorting={isDragging}
      depth={depth}
      kind="virtual"
      icon={
        nestTarget ? (
          <FolderInput className="size-3.5" aria-hidden />
        ) : (
          <Folder className="size-3.5" aria-hidden />
        )
      }
      label={node.name}
      labelNode={
        renaming ? (
          <RenameInput
            initialValue={node.name}
            placeholder={translate("文件夹名称")}
            onCommit={onRenameCommit}
            onCancel={onRenameCancel}
          />
        ) : undefined
      }
      hint={translate("虚拟文件夹 · 拖入素材可归类，不改磁盘路径")}
      count={node.asset_count}
      badge={
        <span className="shrink-0 rounded bg-sky-500/10 px-1 text-[9px] leading-4 font-medium text-sky-600">
          {" "}{translate("虚")}{" "}</span>
      }
      active={active}
      expandable={hasChildren}
      expanded={expanded}
      onToggle={onToggle}
      onOpen={renaming ? undefined : onOpen}
      onDragOver={onDragOver}
      onDragLeave={() => setAssetDropActive(false)}
      onDrop={onDrop}
      dropActive={nestTarget}
      dropEdge={dropEdge}
      actions={
        <RowMenu label={translate("{{p0}} 的操作", { p0: node.name })}>
          <DropdownMenuItem onClick={onCreateChild}>
            <FolderPlus className="size-3.5" aria-hidden />
            {" "}{translate("新建子文件夹")}{" "}</DropdownMenuItem>
          <DropdownMenuItem onClick={onStartRename}>
            <Pencil className="size-3.5" aria-hidden />
            {" "}{translate("重命名")}{" "}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!canMoveUp} onClick={onMoveUp}>
            <ChevronUp className="size-3.5" aria-hidden />
            {" "}{translate("上移")}{" "}</DropdownMenuItem>
          <DropdownMenuItem disabled={!canMoveDown} onClick={onMoveDown}>
            <ChevronDown className="size-3.5" aria-hidden />
            {" "}{translate("下移")}{" "}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <FolderInput className="size-3.5" aria-hidden />
              {" "}{translate("移动到")}{" "}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent style={{ width: 176, minWidth: 176 }}>
              <DropdownMenuItem onClick={() => onMove(node.id, null)}>
                <CornerDownRight className="size-3.5" aria-hidden />
                {" "}{translate("根目录")}{" "}</DropdownMenuItem>
              {moveTargets.map((target) => (
                <DropdownMenuItem key={target.id} onClick={() => onMove(node.id, target.id)}>
                  <span aria-hidden className="text-muted-foreground/60">
                    {"··".repeat(target.depth)}
                  </span>
                  <span className="truncate">{target.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownCollapseItems
            onCollapseSelf={onCollapseSelf}
            onCollapseAll={onCollapseAll}
          />
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 className="size-3.5" aria-hidden />
            {" "}{translate("删除")}{" "}</DropdownMenuItem>
        </RowMenu>
      }
      contextMenu={
        <>
          <ContextMenuItem onClick={onOpen}>
            <FolderOpen className="size-3.5" aria-hidden />
            {" "}{translate("打开")}{" "}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={onCreateChild}>
            <FolderPlus className="size-3.5" aria-hidden />
            {" "}{translate("新建子文件夹")}{" "}</ContextMenuItem>
          <ContextMenuItem onClick={onStartRename}>
            <Pencil className="size-3.5" aria-hidden />
            {" "}{translate("重命名")}{" "}</ContextMenuItem>
          <ContextMenuItem disabled={!canMoveUp} onClick={onMoveUp}>
            <ChevronUp className="size-3.5" aria-hidden />
            {" "}{translate("上移")}{" "}</ContextMenuItem>
          <ContextMenuItem disabled={!canMoveDown} onClick={onMoveDown}>
            <ChevronDown className="size-3.5" aria-hidden />
            {" "}{translate("下移")}{" "}</ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <FolderInput className="size-3.5" aria-hidden />
              {" "}{translate("移动到")}{" "}</ContextMenuSubTrigger>
            <ContextMenuSubContent style={{ width: 176, minWidth: 176 }}>
              <ContextMenuItem onClick={() => onMove(node.id, null)}>
                <CornerDownRight className="size-3.5" aria-hidden />
                {" "}{translate("根目录")}{" "}</ContextMenuItem>
              {moveTargets.map((target) => (
                <ContextMenuItem key={target.id} onClick={() => onMove(node.id, target.id)}>
                  <span aria-hidden className="text-muted-foreground/60">
                    {"··".repeat(target.depth)}
                  </span>
                  <span className="truncate">{target.name}</span>
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <ContextCollapseItems onCollapseSelf={onCollapseSelf} onCollapseAll={onCollapseAll} />
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 className="size-3.5" aria-hidden />
            {" "}{translate("删除")}{" "}</ContextMenuItem>
        </>
      }
    />
  );
}

/** 新建占位行：输入框直接落在目标层级的缩进上，Enter 提交。 */
function DraftRow({
  depth,
  name,
  onCommit,
  onCancel,
}: {
  depth: number;
  name: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  return (
    <TreeRow
      depth={depth}
      kind="virtual"
      icon={<FolderPlus className="size-3.5" aria-hidden />}
      label={translate("新建文件夹")}
      labelNode={
        <RenameInput
          initialValue={name}
          placeholder={translate("文件夹名称")}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      }
      active
    />
  );
}

/**
 * 侧栏文件夹树：磁盘监控根 + 虚拟归类树合成一条连续列表。
 * 两类节点共用同一行视觉；能力差异由菜单内容体现，不需要额外分组标题。
 */
export function FolderTree() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const paths = useAssetsPaths();
  const { startScan, scanning } = useScanContext();
  const rootsQuery = useWatchRoots();
  const virtualQuery = useVirtualFolderTree();
  const roots = useMemo(() => rootsQuery.data ?? [], [rootsQuery.data]);
  const virtualRoots = useMemo(
    () => virtualQuery.data?.tree ?? [],
    [virtualQuery.data],
  );
  const clearTarget = useAssetsUiStore((state) => state.clearTarget);

  const [expandedPhysical, setExpandedPhysical] = useState<Set<string>>(new Set());
  const [expandedVirtual, setExpandedVirtual] = useState<Set<string>>(new Set());
  const virtualInitRef = useRef(false);

  const [error, setError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<WatchRootDTO | null>(null);
  const [pendingVirtualDelete, setPendingVirtualDelete] =
    useState<VirtualFolderNodeDTO | null>(null);
  /** 正在新建的层级：null=根级，string=该节点的子级。 */
  const [draft, setDraft] = useState<{ parentId: string | null } | null>(null);
  /** 新建输入框的当前文本 + 重挂载计数：失败时保留用户输入并重新聚焦。 */
  const [draftName, setDraftName] = useState(translate("未命名文件夹"));
  const [draftKey, setDraftKey] = useState(0);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingPhysicalKey, setRenamingPhysicalKey] = useState<string | null>(null);
  const [activeVirtualId, setActiveVirtualId] = useState<string | null>(null);
  const [virtualDrop, setVirtualDrop] = useState<VirtualDropTarget | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const refreshWatch = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.watchRoots() });
  const refreshVirtual = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.virtualFolders() });

  // 虚拟根首次到达时默认展开一层，之后由用户控制。
  useEffect(() => {
    if (virtualInitRef.current || virtualRoots.length === 0) {
      return;
    }
    virtualInitRef.current = true;
    setExpandedVirtual(new Set(virtualRoots.map((node) => node.id)));
  }, [virtualRoots]);

  const togglePhysical = useCallback((key: string) => {
    setExpandedPhysical((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const toggleVirtual = useCallback((key: string) => {
    setExpandedVirtual((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const startRootDraft = useCallback(() => {
    setDraft({ parentId: null });
    setDraftName(translate("未命名文件夹"));
    setDraftKey((key) => key + 1);
    setRenamingId(null);
    setError(null);
  }, []);

  // Ctrl+Shift+N 与文件管理器惯例一致：在当前层根级新建文件夹。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        startRootDraft();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [startRootDraft]);

  const removeMutation = useMutation({
    mutationFn: (id: string) => watchRootsApi.remove(id),
    onSuccess: (_data, id) => {
      setPendingRemove(null);
      setError(null);
      void refreshWatch();
      if (location.pathname.startsWith(`${paths.folders}/${id}`)) {
        navigate(paths.folders, { replace: true });
      }
    },
    onError: (cause) => {
      setPendingRemove(null);
      setError(describeError(cause));
    },
  });

  const renamePhysicalMutation = useMutation({
    mutationFn: (payload: { rootId: string; rel: string; newName: string }) =>
      watchRootsApi.rename(payload.rootId, {
        new_name: payload.newName,
        ...(payload.rel ? { rel: payload.rel } : {}),
      }),
    onSuccess: async (result, variables) => {
      setRenamingPhysicalKey(null);
      setError(null);
      const oldRel = normalizeRel(variables.rel);
      const parentRel = oldRel.includes("/") ? oldRel.slice(0, oldRel.lastIndexOf("/")) : "";
      const nextRel = parentRel ? `${parentRel}/${result.name}` : result.name;
      // 展开态的键是按相对路径存的，改名后同步迁移，避免子级突然收起。
      const oldKey = physicalKey(variables.rootId, oldRel);
      const newKey = physicalKey(variables.rootId, nextRel);
      setExpandedPhysical((previous) => {
        const next = new Set<string>();
        for (const key of previous) {
          if (key === oldKey) {
            next.add(newKey);
          } else if (key.startsWith(`${oldKey}/`)) {
            next.add(`${newKey}${key.slice(oldKey.length)}`);
          } else {
            next.add(key);
          }
        }
        return next;
      });
      // 正在浏览被改名目录（或其子目录）时，把 ?sub= 同步为真实的新路径。
      if (location.pathname === paths.folder(variables.rootId)) {
        if (currentSub === oldRel || currentSub.startsWith(`${oldRel}/`)) {
          navigate(paths.folder(variables.rootId, `${nextRel}${currentSub.slice(oldRel.length)}`), {
            replace: true,
          });
        }
      }
      await refreshWatch();
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
    },
    onError: (cause) => {
      setRenamingPhysicalKey(null);
      const message = describeError(cause);
      setError(message);
      toast.add({ title: translate("重命名失败"), description: message, type: "error" });
    },
  });

  const putVirtualTree = async (
    transform: (tree: VirtualFolderNodeDTO[]) => VirtualFolderNodeDTO[],
  ): Promise<VirtualFolderTreeDTO> => {
    const current = queryClient.getQueryData<VirtualFolderTreeDTO>(
      queryKeys.virtualFolders(),
    );
    if (!current) {
      throw new Error(translate("虚拟文件夹树尚未加载"));
    }
    return virtualFoldersApi.putTree({
      updated_at: current.updated_at,
      tree: transform(current.tree),
    });
  };

  const onTreeConflict = (cause: unknown, title: string) => {
    if (cause instanceof ApiError && cause.code === "CONFLICT") {
      void refreshVirtual();
      const message = describeError(cause);
      setError(message);
      toast.add({ title, description: message, type: "error" });
      return true;
    }
    return false;
  };

  const createVirtualMutation = useMutation({
    mutationFn: async (payload: { name: string; parent_id?: string }) => {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const parentId = payload.parent_id ?? null;
      const result = await putVirtualTree((tree) =>
        insertVirtualFolder(
          tree,
          {
            id,
            name: payload.name,
            parent_id: parentId ?? undefined,
            sort_order: 0,
            created_at: now,
            updated_at: now,
            asset_count: 0,
            children: [],
          },
          parentId,
        ),
      );
      return result;
    },
    onSuccess: (result, variables) => {
      queryClient.setQueryData(queryKeys.virtualFolders(), result);
      setDraft(null);
      setError(null);
      if (variables.parent_id) {
        const parentId = variables.parent_id;
        setExpandedVirtual((previous) => new Set(previous).add(parentId));
      }
    },
    onError: (cause) => {
      if (onTreeConflict(cause, translate("新建失败"))) {
        setDraftKey((key) => key + 1);
        return;
      }
      const message = describeError(cause);
      setError(message);
      // 失败时把输入框整行重挂载：保留刚输入的名称并重新聚焦，可直接改名重试。
      setDraftKey((key) => key + 1);
      toast.add({ title: translate("新建失败"), description: message, type: "error" });
    },
  });

  const renameVirtualMutation = useMutation({
    mutationFn: (payload: { id: string; name: string }) =>
      putVirtualTree((tree) => renameVirtualFolder(tree, payload.id, payload.name)),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.virtualFolders(), result);
      setRenamingId(null);
      setError(null);
    },
    onError: (cause) => {
      setRenamingId(null);
      if (onTreeConflict(cause, translate("重命名失败"))) {
        return;
      }
      const message = describeError(cause);
      setError(message);
      toast.add({ title: translate("重命名失败"), description: message, type: "error" });
    },
  });

  const moveVirtualMutation = useMutation({
    mutationFn: (payload: { id: string; parentId: string | null; index?: number }) =>
      putVirtualTree((tree) =>
        moveVirtualFolder(tree, payload.id, payload.parentId, payload.index),
      ),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.virtualFolders(), result);
      setError(null);
    },
    onError: (cause) => {
      if (onTreeConflict(cause, translate("移动失败"))) {
        return;
      }
      const message = describeError(cause);
      setError(message);
      toast.add({ title: translate("移动失败"), description: message, type: "error" });
    },
  });

  const deleteVirtualMutation = useMutation({
    mutationFn: (id: string) => putVirtualTree((tree) => removeVirtualSubtree(tree, id)),
    onSuccess: (result, id) => {
      queryClient.setQueryData(queryKeys.virtualFolders(), result);
      setPendingVirtualDelete(null);
      setError(null);
      if (location.pathname.startsWith(`${paths.folders}/v/${id}`)) {
        navigate(paths.folders, { replace: true });
      }
    },
    onError: (cause) => {
      setPendingVirtualDelete(null);
      if (onTreeConflict(cause, translate("删除失败"))) {
        return;
      }
      setError(describeError(cause));
    },
  });

  const dropMembersMutation = useMutation({
    mutationFn: ({ folderId, assetIds }: { folderId: string; assetIds: string[] }) =>
      virtualFoldersApi.addMembers(folderId, assetIds),
    onSuccess: async (response) => {
      await refreshVirtual();
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.add({
        title: translate("已加入虚拟文件夹"),
        description: `${translate("加入 {{p0}} 项", { p0: response.affected })}${response.skipped > 0 ? translate("，跳过 {{p0}}", { p0: response.skipped }) : ""}`,
        type: "success",
      });
    },
    onError: (cause) => {
      toast.add({ title: translate("加入失败"), description: describeError(cause), type: "error" });
    },
  });

  const refreshRoot = useCallback(
    async (root: WatchRootDTO) => {
      setError(null);
      try {
        // 重新扫描监控根永远是原位索引：这里文件本来就在原地，
        // 跟随 `scan.default_mode` 会在用户把默认设成 copy 时把整棵目录重复拷进库。
        await startScan([root.path], "index");
      } catch (cause) {
        setError(describeError(cause));
      }
    },
    [startScan],
  );

  const commitDraft = (name: string) => {
    if (createVirtualMutation.isPending) {
      return;
    }
    setDraftName(name);
    createVirtualMutation.mutate({ name, parent_id: draft?.parentId ?? undefined });
  };

  const startChildDraft = (parentId: string) => {
    setDraft({ parentId });
    setDraftName(translate("未命名文件夹"));
    setDraftKey((key) => key + 1);
    setExpandedVirtual((previous) => new Set(previous).add(parentId));
    setRenamingId(null);
    setError(null);
  };

  const collapseVirtualSelf = (id: string) => {
    setExpandedVirtual((previous) => {
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  };

  const collapseVirtualAll = () => setExpandedVirtual(new Set());
  const collapsePhysicalAll = () => setExpandedPhysical(new Set());

  const currentSub = useMemo(
    () => normalizeRel(new URLSearchParams(location.search).get("sub") ?? ""),
    [location.search],
  );

  const rootRows: PhysicalRow[] = useMemo(
    () =>
      roots.map((root) => ({
        key: root.id,
        rootId: root.id,
        rel: "",
        label: folderDisplayName(root.path),
        hint: root.path,
        isRoot: true,
      })),
    [roots],
  );

  const renderPhysicalRow = useCallback(
    (row: PhysicalRow) => {
      const active =
        location.pathname === paths.folder(row.rootId) &&
        currentSub === normalizeRel(row.rel);
      const root = row.isRoot ? roots.find((item) => item.id === row.rootId) : undefined;
      const expanded = expandedPhysical.has(row.key);
      const renaming = renamingPhysicalKey === row.key;

      const openRow = () => {
        clearTarget();
        navigate(paths.folder(row.rootId, row.rel || undefined));
      };
      const startRename = () => {
        setRenamingPhysicalKey(row.key);
        setRenamingId(null);
        setDraft(null);
        setError(null);
      };
      const collapseSelf = () => {
        setExpandedPhysical((previous) => {
          const next = new Set(previous);
          next.delete(row.key);
          return next;
        });
      };

      return (
        <TreeRow
          depth={row.isRoot ? 0 : 1}
          kind="physical"
          icon={<FolderOpen className="size-3.5" aria-hidden />}
          label={row.label}
          labelNode={
            renaming ? (
              <RenameInput
                initialValue={row.label}
                placeholder={translate("文件夹名称")}
                onCommit={(name) =>
                  renamePhysicalMutation.mutate({
                    rootId: row.rootId,
                    rel: row.rel,
                    newName: name,
                  })
                }
                onCancel={() => setRenamingPhysicalKey(null)}
              />
            ) : undefined
          }
          hint={row.hint}
          count={row.count}
          badge={
            row.isRoot ? (
              <span className="shrink-0 rounded bg-emerald-500/10 px-1 text-[9px] leading-4 font-medium text-emerald-600">
                {" "}{translate("监")}{" "}</span>
            ) : undefined
          }
          active={active}
          expandable
          expanded={expanded}
          loading={scanning && row.isRoot}
          onToggle={() => togglePhysical(row.key)}
          onOpen={renaming ? undefined : openRow}
          actions={
            <RowMenu label={translate("{{p0}} 的操作", { p0: row.label })}>
              <DropdownMenuItem onClick={startRename}>
                <Pencil className="size-3.5" aria-hidden />
                {" "}{translate("重命名")}{" "}</DropdownMenuItem>
              {root && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled={scanning} onClick={() => void refreshRoot(root)}>
                    <RefreshCw className="size-3.5" aria-hidden />
                    {" "}{translate("刷新扫描")}{" "}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => setPendingRemove(root)}>
                    <Trash2 className="size-3.5" aria-hidden />
                    {" "}{translate("停止监控")}{" "}</DropdownMenuItem>
                </>
              )}
            </RowMenu>
          }
          contextMenu={
            <>
              <ContextMenuItem onClick={openRow}>
                <FolderOpen className="size-3.5" aria-hidden />
                {" "}{translate("打开")}{" "}</ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={startRename}>
                <Pencil className="size-3.5" aria-hidden />
                {" "}{translate("重命名")}{" "}</ContextMenuItem>
              {root && (
                <ContextMenuItem disabled={scanning} onClick={() => void refreshRoot(root)}>
                  <RefreshCw className="size-3.5" aria-hidden />
                  {" "}{translate("刷新扫描")}{" "}</ContextMenuItem>
              )}
              <ContextMenuSeparator />
              <ContextCollapseItems
                onCollapseSelf={collapseSelf}
                onCollapseAll={collapsePhysicalAll}
              />
              {root && (
                <>
                  <ContextMenuSeparator />
                  <ContextMenuItem variant="destructive" onClick={() => setPendingRemove(root)}>
                    <Trash2 className="size-3.5" aria-hidden />
                    {" "}{translate("停止监控")}{" "}</ContextMenuItem>
                </>
              )}
            </>
          }
        />
      );
    },
    [
      clearTarget,
      currentSub,
      expandedPhysical,
      location.pathname,
      navigate,
      paths,
      refreshRoot,
      renamePhysicalMutation,
      renamingPhysicalKey,
      roots,
      scanning,
      togglePhysical,
    ],
  );

  const moveVirtual = useCallback(
    (folderId: string, parentId: string | null) => {
      // 换父级不带 index = 落到新父级末尾，和文件管理器「移动到」一致。
      moveVirtualMutation.mutate({ id: folderId, parentId });
    },
    [moveVirtualMutation],
  );

  /** 拖到某行的上/下边缘：插到它前/后，父级跟随目标行。 */
  const reorderVirtual = useCallback(
    (folderId: string, targetId: string, edge: "before" | "after") => {
      const target = locateSibling(virtualRoots, targetId);
      if (!target) {
        return;
      }
      const source = locateSibling(virtualRoots, folderId);
      const parentId = target.parent?.id ?? null;
      let index = target.index + (edge === "after" ? 1 : 0);
      // 同父级且原本在目标前面：摘掉自己后，目标下标前移一位。
      if (source && (source.parent?.id ?? null) === parentId && source.index < index) {
        index -= 1;
      }
      moveVirtualMutation.mutate({ id: folderId, parentId, index });
    },
    [moveVirtualMutation, virtualRoots],
  );

  /** 同级上移 / 下移：只改 index，父级不动。 */
  const shiftVirtual = useCallback(
    (folderId: string, delta: -1 | 1) => {
      const spot = locateSibling(virtualRoots, folderId);
      if (!spot) {
        return;
      }
      const next = spot.index + delta;
      if (next < 0 || next >= spot.siblings.length) {
        return;
      }
      moveVirtualMutation.mutate({
        id: folderId,
        parentId: spot.parent?.id ?? null,
        index: next,
      });
    },
    [moveVirtualMutation, virtualRoots],
  );

  const onVirtualDragStart = (event: DragStartEvent) => {
    setActiveVirtualId(String(event.active.id));
  };

  const onVirtualDragOver = (event: DragOverEvent) => {
    setVirtualDrop(readDropTarget(event));
  };

  const onVirtualDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const target = readDropTarget(event);
    setActiveVirtualId(null);
    setVirtualDrop(null);
    if (!target) {
      return;
    }
    if (target.zone === "inside") {
      moveVirtual(activeId, target.overId);
      setExpandedVirtual((previous) => new Set(previous).add(target.overId));
      return;
    }
    reorderVirtual(activeId, target.overId, target.zone);
    const targetSpot = locateSibling(virtualRoots, target.overId);
    const sourceSpot = locateSibling(virtualRoots, activeId);
    const nextParent = targetSpot?.parent?.id ?? null;
    if (nextParent && nextParent !== (sourceSpot?.parent?.id ?? null)) {
      setExpandedVirtual((previous) => new Set(previous).add(nextParent));
    }
  };

  const visibleVirtualRows = useMemo(
    () => flattenVisibleVirtual(virtualRoots, expandedVirtual, draft),
    [virtualRoots, expandedVirtual, draft],
  );
  const sortableVirtualIds = useMemo(
    () =>
      visibleVirtualRows
        .filter((row) => row.kind === "folder")
        .map((row) => row.id),
    [visibleVirtualRows],
  );
  const activeVirtualNode = activeVirtualId
    ? findVirtualFolder(virtualRoots, activeVirtualId)
    : undefined;

  const folderCount = roots.length + flattenVirtualFolders(virtualRoots).length;
  const nothingYet = !rootsQuery.isLoading && roots.length === 0 && virtualRoots.length === 0;

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between px-3 pt-3 pb-1">
        <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase">
          {" "}{translate("文件夹")}{" "}{folderCount > 0 && (
            <span className="ml-1 font-medium text-muted-foreground/50">({folderCount})</span>
          )}
        </span>
        <button
          type="button"
          onClick={startRootDraft}
          aria-label={translate("新建文件夹")}
          title={translate("新建文件夹 (Ctrl+Shift+N)")}
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
      </div>

      {error && <p className="px-3 pb-1 text-[11px] text-destructive">{error}</p>}

      <div className="max-h-72 min-h-0 overflow-y-auto px-1 pb-1">
        {rootsQuery.isLoading && (
          <p className="px-2 py-1 text-[11px] text-muted-foreground">{translate("加载文件夹…")}</p>
        )}
        {nothingYet && !draft && (
          <p className="px-2 py-1 text-[11px] leading-4 text-muted-foreground">
            {" "}{translate("还没有文件夹。点右上角 + 新建文件夹。")}{" "}</p>
        )}

        {rootRows.length > 0 && (
          <Tree
            items={rootRows}
            getKey={(row) => row.key}
            getExpandable={() => true}
            expanded={expandedPhysical}
            onToggle={togglePhysical}
            renderRow={renderPhysicalRow}
            renderChildren={(row) => (
              <PhysicalChildren
                rootId={row.rootId}
                rel={row.rel}
                depth={1}
                expanded={expandedPhysical}
                onToggle={togglePhysical}
                renderRow={renderPhysicalRow}
              />
            )}
          />
        )}

        {/* 物理与虚拟合成一条列表：不加分组标题，靠「监 / 虚」角标区分。 */}
        {rootRows.length > 0 && (visibleVirtualRows.length > 0 || draft?.parentId === null) && (
          <div className="my-1 border-t border-border/60" aria-hidden />
        )}

        {virtualQuery.isLoading && (
          <p className="px-2 py-1 text-[11px] text-muted-foreground">{translate("加载文件夹…")}</p>
        )}

        {visibleVirtualRows.length > 0 && (
          <DndContext
            sensors={sensors}
            collisionDetection={virtualCollisionDetection}
            onDragStart={onVirtualDragStart}
            onDragOver={onVirtualDragOver}
            onDragEnd={onVirtualDragEnd}
            onDragCancel={() => {
              setActiveVirtualId(null);
              setVirtualDrop(null);
            }}
          >
            <SortableContext items={sortableVirtualIds} strategy={noSortingStrategy}>
              <ul role="tree" className="space-y-0.5">
                {visibleVirtualRows.map((row) => {
                  const drop = virtualDrop?.overId === row.id ? virtualDrop.zone : null;
                  const node = row.node;
                  return (
                    <li
                      key={row.id}
                      role="treeitem"
                      aria-expanded={
                        node && (node.children.length > 0 || draft?.parentId === node.id)
                          ? expandedVirtual.has(row.id)
                          : undefined
                      }
                    >
                      {!node ? (
                        <DraftRow
                          key={draftKey}
                          depth={row.depth}
                          name={draftName}
                          onCommit={commitDraft}
                          onCancel={() => setDraft(null)}
                        />
                      ) : (
                        <VirtualFolderRow
                          node={node}
                          depth={row.depth}
                          expanded={expandedVirtual.has(row.id)}
                          active={location.pathname === paths.virtualFolder(node.id)}
                          renaming={renamingId === node.id}
                          tree={virtualRoots}
                          dropActive={drop === "inside"}
                          dropEdge={drop === "before" || drop === "after" ? drop : undefined}
                          onToggle={() => toggleVirtual(node.id)}
                          onOpen={() => {
                            clearTarget();
                            navigate(paths.virtualFolder(node.id));
                          }}
                          onCreateChild={() => startChildDraft(node.id)}
                          onStartRename={() => {
                            setRenamingId(node.id);
                            setDraft(null);
                            setError(null);
                          }}
                          onRenameCommit={(name) =>
                            renameVirtualMutation.mutate({ id: node.id, name })
                          }
                          onRenameCancel={() => setRenamingId(null)}
                          onDelete={() => setPendingVirtualDelete(node)}
                          onMove={moveVirtual}
                          canMoveUp={locateSibling(virtualRoots, node.id)?.index !== 0}
                          canMoveDown={(() => {
                            const spot = locateSibling(virtualRoots, node.id);
                            return Boolean(spot && spot.index < spot.siblings.length - 1);
                          })()}
                          onMoveUp={() => shiftVirtual(node.id, -1)}
                          onMoveDown={() => shiftVirtual(node.id, 1)}
                          onCollapseSelf={() => collapseVirtualSelf(node.id)}
                          onCollapseAll={collapseVirtualAll}
                          onDropAssets={(assetIds) =>
                            dropMembersMutation.mutate({ folderId: node.id, assetIds })
                          }
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </SortableContext>
            <DragOverlay dropAnimation={null}>
              {activeVirtualNode && (
                <div className="rounded-md bg-background/95 shadow-md ring-1 ring-border">
                  <TreeRow
                    depth={0}
                    kind="virtual"
                    icon={<Folder className="size-3.5" aria-hidden />}
                    label={activeVirtualNode.name}
                    count={activeVirtualNode.asset_count}
                    badge={
                      <span className="shrink-0 rounded bg-sky-500/10 px-1 text-[9px] leading-4 font-medium text-sky-600">
                        {" "}{translate("虚")}{" "}</span>
                    }
                    active
                  />
                </div>
              )}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      <AlertDialog
        open={Boolean(pendingRemove)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingRemove(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {translate("停止监控「{{p0}}」？", {
                p0: pendingRemove ? folderDisplayName(pendingRemove.path) : "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("只停止监控，已入库素材仍留在库中，不会删除磁盘文件。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removeMutation.isPending}
              onClick={() => {
                if (pendingRemove) {
                  removeMutation.mutate(pendingRemove.id);
                }
              }}
            >
              {" "}{translate("停止监控")}{" "}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(pendingVirtualDelete)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingVirtualDelete(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {translate("删除文件夹「{{p0}}」？", { p0: pendingVirtualDelete?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("将删除该夹及其子夹与成员映射，不会删除素材库记录或磁盘文件。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteVirtualMutation.isPending}
              onClick={() => {
                if (pendingVirtualDelete) {
                  deleteVirtualMutation.mutate(pendingVirtualDelete.id);
                }
              }}
            >
              {" "}{translate("删除")}{" "}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
