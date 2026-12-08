import { useState, type CSSProperties, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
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
import { toast } from "@hdm/ui/components/toast";
import { ApiError } from "@/api/client";
import { virtualFoldersApi, watchRootsApi } from "@/api/assets";
import type { VirtualFolderNodeDTO, WatchRootDTO, WatchSubfolderDTO } from "@/api/types";
import { useScanContext } from "@/features/assets/ScanProvider";
import { queryKeys, useVirtualFolderTree, useWatchRoots } from "@/features/assets/hooks";
import { isDesktop, pickAssets } from "@/lib/desktop";
import { describeError } from "@/lib/errors";
import { folderDisplayName, folderPath, LIBRARY_FOLDERS_PATH, virtualFolderPath } from "./paths";
import {
  HDM_ASSET_IDS_MIME,
  parseAssetIdsTransfer,
} from "./virtualFolderTree";

function explainWatchError(cause: unknown): string {
  if (cause instanceof ApiError && cause.code === "DUPLICATE_WATCH_ROOT") {
    return "该目录已在监控中";
  }
  if (cause instanceof ApiError && cause.code === "INVALID_PATH") {
    return cause.message;
  }
  return describeError(cause);
}

function rowStyle(depth: number): CSSProperties {
  return { paddingLeft: 8 + depth * 10 };
}

function SubfolderList(props: { rootId: string; rel: string; depth: number }) {
  const query = useQuery({
    queryKey: [...queryKeys.watchRoots(), "sub", props.rootId, props.rel],
    queryFn: () => watchRootsApi.subfolders(props.rootId, props.rel || undefined),
    staleTime: 30_000,
  });

  if (query.isLoading) {
    return <p className="px-2 py-1 text-[11px] text-muted-foreground">加载子目录…</p>;
  }
  if (query.error) {
    return <p className="px-2 py-1 text-[11px] text-destructive">{describeError(query.error)}</p>;
  }

  const items = query.data ?? [];
  if (items.length === 0) {
    return <p className="px-2 py-1 text-[11px] text-muted-foreground">无子目录</p>;
  }

  return (
    <ul className="space-y-0.5">
      {items.map((item) => (
        <SubfolderNode
          key={item.path_prefix}
          rootId={props.rootId}
          parentRel={props.rel}
          item={item}
          depth={props.depth}
        />
      ))}
    </ul>
  );
}

function SubfolderNode(props: {
  rootId: string;
  parentRel: string;
  item: WatchSubfolderDTO;
  depth: number;
}) {
  const [open, setOpen] = useState(false);
  const rel = props.parentRel
    ? `${props.parentRel.replace(/[\\/]+$/, "")}/${props.item.name}`
    : props.item.name;
  const to = folderPath(props.rootId, rel);

  return (
    <li>
      <div className="group flex items-center gap-0.5" style={rowStyle(props.depth)}>
        <button
          type="button"
          aria-label={open ? "收起" : "展开"}
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        <NavLink
          to={to}
          title={props.item.path_prefix}
          className={({ isActive }) =>
            "flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors " +
            (isActive
              ? "bg-primary/10 font-medium text-primary"
              : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground")
          }
        >
          <FolderOpen className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{props.item.name}</span>
          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
            {props.item.asset_count}
          </span>
        </NavLink>
      </div>
      {open && <SubfolderList rootId={props.rootId} rel={rel} depth={props.depth + 1} />}
    </li>
  );
}

function RootNode(props: {
  root: WatchRootDTO;
  onRemove: (root: WatchRootDTO) => void;
  onRefresh: (root: WatchRootDTO) => void;
  refreshing: boolean;
}) {
  const [open, setOpen] = useState(false);
  const to = folderPath(props.root.id);
  const label = folderDisplayName(props.root.path);

  return (
    <li>
      <div className="group flex items-center gap-0.5" style={rowStyle(0)}>
        <button
          type="button"
          aria-label={open ? "收起" : "展开"}
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        <NavLink
          to={to}
          end
          title={props.root.path}
          className={({ isActive }) =>
            "flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors " +
            (isActive
              ? "bg-primary/10 font-medium text-primary"
              : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground")
          }
        >
          <FolderOpen className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
          <span className="ml-auto shrink-0 text-[10px] text-emerald-600" title="监控中">
            监
          </span>
        </NavLink>
        <button
          type="button"
          aria-label={`刷新 ${label}`}
          disabled={props.refreshing}
          onClick={() => props.onRefresh(props.root)}
          className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
        >
          <RefreshCw className="size-3" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`移除 ${label}`}
          onClick={() => props.onRemove(props.root)}
          className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
        >
          <Trash2 className="size-3" aria-hidden />
        </button>
      </div>
      {open && <SubfolderList rootId={props.root.id} rel="" depth={1} />}
    </li>
  );
}

function VirtualNode(props: {
  node: VirtualFolderNodeDTO;
  depth: number;
  onCreateChild: (parentId: string) => void;
  onRename: (node: VirtualFolderNodeDTO) => void;
  onDelete: (node: VirtualFolderNodeDTO) => void;
  onDropAssets: (folderId: string, assetIds: string[]) => void;
}) {
  const [open, setOpen] = useState(props.depth === 0);
  const [dragOver, setDragOver] = useState(false);
  const hasChildren = props.node.children.length > 0;
  const to = virtualFolderPath(props.node.id);

  const onDragOver = (event: DragEvent) => {
    if (![...event.dataTransfer.types].includes(HDM_ASSET_IDS_MIME)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const raw = event.dataTransfer.getData(HDM_ASSET_IDS_MIME);
    const ids = parseAssetIdsTransfer(raw);
    if (ids.length > 0) {
      props.onDropAssets(props.node.id, ids);
    }
  };

  return (
    <li>
      <div
        className={
          "group flex items-center gap-0.5 " + (dragOver ? "bg-primary/10 ring-1 ring-primary/40" : "")
        }
        style={rowStyle(props.depth)}
        onDragOver={onDragOver}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <button
          type="button"
          aria-label={open ? "收起" : "展开"}
          className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
          onClick={() => setOpen((value) => !value)}
        >
          {hasChildren || open ? (
            open ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )
          ) : (
            <span className="size-3" />
          )}
        </button>
        <NavLink
          to={to}
          title="虚拟文件夹 · 拖入素材可加入（不改磁盘路径）"
          className={({ isActive }) =>
            "flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors " +
            (isActive
              ? "bg-primary/10 font-medium text-primary"
              : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground")
          }
        >
          <Folder className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{props.node.name}</span>
          <span className="ml-auto shrink-0 text-[10px] text-sky-600" title="虚拟">
            虚
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{props.node.asset_count}</span>
        </NavLink>
        <button
          type="button"
          aria-label={`在「${props.node.name}」下新建`}
          onClick={() => props.onCreateChild(props.node.id)}
          className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
        >
          <Plus className="size-3" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`重命名 ${props.node.name}`}
          onClick={() => props.onRename(props.node)}
          className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
        >
          <Pencil className="size-3" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`删除 ${props.node.name}`}
          onClick={() => props.onDelete(props.node)}
          className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
        >
          <Trash2 className="size-3" aria-hidden />
        </button>
      </div>
      {open && hasChildren && (
        <ul className="space-y-0.5">
          {props.node.children.map((child) => (
            <VirtualNode
              key={child.id}
              node={child}
              depth={props.depth + 1}
              onCreateChild={props.onCreateChild}
              onRename={props.onRename}
              onDelete={props.onDelete}
              onDropAssets={props.onDropAssets}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * 侧栏文件夹树：物理根 = watch_roots；虚拟夹 = virtual_folders（可拖入归类，不改路径）。
 */
export function FolderTree() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { startScan, scanning } = useScanContext();
  const rootsQuery = useWatchRoots();
  const virtualQuery = useVirtualFolderTree();
  const roots = rootsQuery.data ?? [];
  const virtualRoots = virtualQuery.data ?? [];
  const desktop = isDesktop();

  const [error, setError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<WatchRootDTO | null>(null);
  const [pendingVirtualDelete, setPendingVirtualDelete] = useState<VirtualFolderNodeDTO | null>(
    null,
  );
  const [pathInput, setPathInput] = useState("");
  const [addingOpen, setAddingOpen] = useState(false);
  const [creatingVirtual, setCreatingVirtual] = useState<{ parentId?: string } | null>(null);
  const [virtualName, setVirtualName] = useState("");
  const [renaming, setRenaming] = useState<VirtualFolderNodeDTO | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const refreshWatch = () => queryClient.invalidateQueries({ queryKey: queryKeys.watchRoots() });
  const refreshVirtual = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.virtualFolders() });

  const createMutation = useMutation({
    mutationFn: async (path: string) => {
      const dto = await watchRootsApi.create({ path, recursive: true });
      await startScan([dto.path]);
      return dto;
    },
    onSuccess: (dto) => {
      setPathInput("");
      setAddingOpen(false);
      setError(null);
      void refreshWatch();
      navigate(folderPath(dto.id));
    },
    onError: (cause) => setError(explainWatchError(cause)),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => watchRootsApi.remove(id),
    onSuccess: (_data, id) => {
      setPendingRemove(null);
      setError(null);
      void refreshWatch();
      if (
        location.pathname.startsWith(`/folders/${id}`) ||
        location.pathname.includes(encodeURIComponent(id))
      ) {
        navigate(LIBRARY_FOLDERS_PATH, { replace: true });
      }
    },
    onError: (cause) => {
      setPendingRemove(null);
      setError(describeError(cause));
    },
  });

  const createVirtualMutation = useMutation({
    mutationFn: (payload: { name: string; parent_id?: string }) =>
      virtualFoldersApi.create(payload),
    onSuccess: (dto) => {
      setCreatingVirtual(null);
      setVirtualName("");
      setError(null);
      void refreshVirtual();
      navigate(virtualFolderPath(dto.id));
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const renameVirtualMutation = useMutation({
    mutationFn: (payload: { id: string; name: string }) =>
      virtualFoldersApi.update(payload.id, { name: payload.name }),
    onSuccess: () => {
      setRenaming(null);
      setRenameValue("");
      setError(null);
      void refreshVirtual();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const deleteVirtualMutation = useMutation({
    mutationFn: (id: string) => virtualFoldersApi.remove(id),
    onSuccess: (_data, id) => {
      setPendingVirtualDelete(null);
      setError(null);
      void refreshVirtual();
      if (location.pathname.includes(`/folders/v/${encodeURIComponent(id)}`)) {
        navigate(LIBRARY_FOLDERS_PATH, { replace: true });
      }
    },
    onError: (cause) => {
      setPendingVirtualDelete(null);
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
        title: "已加入虚拟文件夹",
        description: `加入 ${response.affected} 项${response.skipped > 0 ? `，跳过 ${response.skipped}` : ""}`,
        type: "success",
      });
    },
    onError: (cause) => {
      toast.add({ title: "加入失败", description: describeError(cause), type: "error" });
    },
  });

  const addFromDialog = async () => {
    setError(null);
    const paths = await pickAssets("folders");
    if (paths.length > 0) {
      createMutation.mutate(paths[0]);
    }
  };

  const addFromInput = () => {
    const path = pathInput.trim();
    if (!path || createMutation.isPending) {
      return;
    }
    setError(null);
    createMutation.mutate(path);
  };

  const refreshRoot = async (root: WatchRootDTO) => {
    setError(null);
    try {
      await startScan([root.path]);
    } catch (cause) {
      setError(describeError(cause));
    }
  };

  const submitCreateVirtual = () => {
    const name = virtualName.trim();
    if (!name || createVirtualMutation.isPending) {
      return;
    }
    createVirtualMutation.mutate({
      name,
      parent_id: creatingVirtual?.parentId,
    });
  };

  const submitRename = () => {
    const name = renameValue.trim();
    if (!renaming || !name || renameVirtualMutation.isPending) {
      return;
    }
    renameVirtualMutation.mutate({ id: renaming.id, name });
  };

  return (
    <div className="flex min-h-0 flex-col gap-1">
      <div className="flex items-center justify-between px-3 pb-1">
        <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">文件夹</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="新建虚拟文件夹"
            title="新建虚拟文件夹"
            onClick={() => {
              setCreatingVirtual({});
              setVirtualName("");
              setAddingOpen(false);
            }}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <Folder className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="添加监控目录"
            title="添加文件夹（监控并扫描）"
            onClick={() => {
              setAddingOpen((value) => !value);
              setCreatingVirtual(null);
            }}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        </div>
      </div>

      {addingOpen && (
        <div className="mx-2 mb-1 space-y-1.5 rounded-lg border border-border bg-background/70 p-2">
          {desktop && (
            <button
              type="button"
              disabled={createMutation.isPending || scanning}
              onClick={() => void addFromDialog()}
              className="flex h-7 w-full items-center justify-center rounded-md border border-input bg-background text-[11px] transition-colors hover:bg-muted"
            >
              选择目录
            </button>
          )}
          <div className="flex gap-1">
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  addFromInput();
                }
              }}
              placeholder="或输入绝对路径"
              aria-label="文件夹路径"
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-[11px] outline-none focus-visible:border-ring"
            />
            <button
              type="button"
              disabled={createMutation.isPending || scanning}
              onClick={addFromInput}
              className="h-7 shrink-0 rounded-md border border-input bg-background px-2 text-[11px] transition-colors hover:bg-muted"
            >
              添加
            </button>
          </div>
        </div>
      )}

      {creatingVirtual && (
        <div className="mx-2 mb-1 space-y-1.5 rounded-lg border border-border bg-background/70 p-2">
          <p className="text-[11px] text-muted-foreground">
            {creatingVirtual.parentId ? "新建子虚拟文件夹" : "新建虚拟文件夹"}
          </p>
          <div className="flex gap-1">
            <input
              autoFocus
              value={virtualName}
              onChange={(event) => setVirtualName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  submitCreateVirtual();
                }
                if (event.key === "Escape") {
                  setCreatingVirtual(null);
                }
              }}
              placeholder="名称"
              aria-label="虚拟文件夹名称"
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-[11px] outline-none focus-visible:border-ring"
            />
            <button
              type="button"
              disabled={createVirtualMutation.isPending || !virtualName.trim()}
              onClick={submitCreateVirtual}
              className="h-7 shrink-0 rounded-md border border-input bg-background px-2 text-[11px] transition-colors hover:bg-muted"
            >
              创建
            </button>
          </div>
        </div>
      )}

      {renaming && (
        <div className="mx-2 mb-1 space-y-1.5 rounded-lg border border-border bg-background/70 p-2">
          <p className="text-[11px] text-muted-foreground">重命名「{renaming.name}」</p>
          <div className="flex gap-1">
            <input
              autoFocus
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  submitRename();
                }
                if (event.key === "Escape") {
                  setRenaming(null);
                }
              }}
              aria-label="新名称"
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-[11px] outline-none focus-visible:border-ring"
            />
            <button
              type="button"
              disabled={renameVirtualMutation.isPending || !renameValue.trim()}
              onClick={submitRename}
              className="h-7 shrink-0 rounded-md border border-input bg-background px-2 text-[11px] transition-colors hover:bg-muted"
            >
              保存
            </button>
          </div>
        </div>
      )}

      {error && <p className="px-3 text-[11px] text-destructive">{error}</p>}

      <div className="max-h-64 min-h-0 overflow-y-auto px-1 pb-1">
        {rootsQuery.isLoading && (
          <p className="px-2 py-1 text-[11px] text-muted-foreground">加载文件夹…</p>
        )}
        {!rootsQuery.isLoading && roots.length === 0 && virtualRoots.length === 0 && (
          <p className="px-2 py-1 text-[11px] leading-4 text-muted-foreground">
            还没有文件夹。点 + 添加监控目录，或点文件夹图标新建虚拟夹。
          </p>
        )}
        <ul className="space-y-0.5">
          {roots.map((root) => (
            <RootNode
              key={root.id}
              root={root}
              refreshing={scanning}
              onRemove={setPendingRemove}
              onRefresh={(item) => void refreshRoot(item)}
            />
          ))}
        </ul>

        {(virtualRoots.length > 0 || virtualQuery.isLoading) && (
          <>
            <p className="mt-2 px-2 text-[10px] font-medium tracking-wide text-muted-foreground">
              虚拟
            </p>
            {virtualQuery.isLoading && (
              <p className="px-2 py-1 text-[11px] text-muted-foreground">加载虚拟文件夹…</p>
            )}
            <ul className="space-y-0.5">
              {virtualRoots.map((node) => (
                <VirtualNode
                  key={node.id}
                  node={node}
                  depth={0}
                  onCreateChild={(parentId) => {
                    setCreatingVirtual({ parentId });
                    setVirtualName("");
                    setAddingOpen(false);
                    setRenaming(null);
                  }}
                  onRename={(item) => {
                    setRenaming(item);
                    setRenameValue(item.name);
                    setCreatingVirtual(null);
                    setAddingOpen(false);
                  }}
                  onDelete={setPendingVirtualDelete}
                  onDropAssets={(folderId, assetIds) =>
                    dropMembersMutation.mutate({ folderId, assetIds })
                  }
                />
              ))}
            </ul>
          </>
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
              停止监控「{pendingRemove ? folderDisplayName(pendingRemove.path) : ""}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              只停止监控，已入库素材仍留在库中，不会删除磁盘文件。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removeMutation.isPending}
              onClick={() => {
                if (pendingRemove) {
                  removeMutation.mutate(pendingRemove.id);
                }
              }}
            >
              停止监控
            </AlertDialogAction>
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
            <AlertDialogTitle>删除虚拟文件夹「{pendingVirtualDelete?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              将删除该夹及其子夹与成员映射，不会删除素材库记录或磁盘文件。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteVirtualMutation.isPending}
              onClick={() => {
                if (pendingVirtualDelete) {
                  deleteVirtualMutation.mutate(pendingVirtualDelete.id);
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
