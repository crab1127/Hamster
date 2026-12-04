import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Check,
  FolderOpen,
  Globe2,
  LayoutGrid,
  Pencil,
  Settings,
  Tags,
  Trash2,
  X,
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
import { collectionsApi, systemApi } from "@/api/assets";
import type { CollectionDTO } from "@/api/types";
import { queryKeys } from "@/features/assets/hooks";
import { TagManager } from "@/features/tags/TagManager";
import { FolderTree } from "./FolderTree";
import {
  LIBRARY_ALL_PATH,
  LIBRARY_COLLECT_PATH,
  LIBRARY_SETTINGS_PATH,
  LIBRARY_TRASH_PATH,
  collectionPath,
} from "./paths";
import { describeError } from "@/lib/errors";

/** 标签管理夹在中间，用按钮打开弹层，故拆成两段 NavLink。 */
const FIXED_BEFORE_TAGS = [
  { to: LIBRARY_ALL_PATH, label: "全部素材", icon: LayoutGrid, end: true },
];
const FIXED_AFTER_TAGS = [
  { to: LIBRARY_COLLECT_PATH, label: "素材采集", icon: Globe2, end: true },
  { to: LIBRARY_TRASH_PATH, label: "回收站", icon: Trash2, end: true },
];

const itemClass = (active: boolean) =>
  "flex h-8 w-full items-center gap-2 px-2 text-xs transition-colors " +
  (active
    ? "bg-background font-medium text-foreground shadow-sm"
    : "text-muted-foreground hover:bg-background/60 hover:text-foreground");

/**
 * 左侧一级导航（迭代 09 IA）：全部 / 标签 / 采集 / 回收站 → 文件夹壳 → 智能合集 → 设置。
 * 未使用、已使用、重复文件、监控目录不再占侧栏。
 */
export function LibrarySidebar() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const health = useQuery({
    queryKey: ["health"],
    queryFn: systemApi.health,
    staleTime: 30_000,
    retry: false,
  });

  const collections = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: collectionsApi.list,
    staleTime: 30_000,
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<CollectionDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tagsOpen, setTagsOpen] = useState(false);

  const refreshCollections = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.collections() });

  const renameMutation = useMutation({
    mutationFn: (payload: { id: string; name: string }) =>
      collectionsApi.update(payload.id, { name: payload.name }),
    onSuccess: () => {
      setEditingId(null);
      setError(null);
      void refreshCollections();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => collectionsApi.remove(id),
    onSuccess: (_data, id) => {
      setPendingDelete(null);
      setError(null);
      void refreshCollections();
      if (location.pathname === collectionPath(id)) {
        navigate(LIBRARY_ALL_PATH, { replace: true });
      }
    },
    onError: (cause) => {
      setPendingDelete(null);
      setError(describeError(cause));
    },
  });

  const submitRename = () => {
    const name = draftName.trim();
    if (!editingId || !name) {
      setEditingId(null);
      return;
    }
    renameMutation.mutate({ id: editingId, name });
  };

  const items = collections.data ?? [];

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-muted/20">
      <div className="flex h-14 shrink-0 items-center px-4">
        <span className="text-sm font-semibold tracking-tight">HDM Assets</span>
      </div>

      <nav className="flex shrink-0 flex-col gap-0.5 px-2 py-2">
        {FIXED_BEFORE_TAGS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => itemClass(isActive)}>
              {({ isActive }) => (
                <>
                  <Icon className="size-3.5" aria-hidden />
                  {item.label}
                  {isActive && <span className="sr-only">（当前）</span>}
                </>
              )}
            </NavLink>
          );
        })}
        <button type="button" onClick={() => setTagsOpen(true)} className={itemClass(false)}>
          <Tags className="size-3.5" aria-hidden />
          标签管理
        </button>
        {FIXED_AFTER_TAGS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => itemClass(isActive)}>
              {({ isActive }) => (
                <>
                  <Icon className="size-3.5" aria-hidden />
                  {item.label}
                  {isActive && <span className="sr-only">（当前）</span>}
                </>
              )}
            </NavLink>
          );
        })}
      </nav>

      <div className="shrink-0 border-t border-border py-2">
        <FolderTree />
      </div>

      <div className="flex shrink-0 items-center justify-between px-3 pb-1 pt-1">
        <span className="text-[11px] font-medium tracking-wide text-muted-foreground">智能合集</span>
      </div>

      {error && <p className="shrink-0 px-3 pb-1 text-[11px] text-destructive">{error}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {collections.isLoading && (
          <p className="px-2 py-1 text-[11px] text-muted-foreground">加载合集…</p>
        )}
        {!collections.isLoading && items.length === 0 && (
          <p className="px-2 py-1 text-[11px] leading-4 text-muted-foreground">
            还没有合集。设置筛选后点工具条的「存为集合」。
          </p>
        )}

        {items.map((collection) => {
          if (editingId === collection.id) {
            return (
              <div key={collection.id} className="flex items-center gap-0.5 py-0.5">
                <input
                  autoFocus
                  value={draftName}
                  aria-label="合集新名称"
                  onChange={(event) => setDraftName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      submitRename();
                    }
                    if (event.key === "Escape") {
                      setEditingId(null);
                    }
                  }}
                  className="h-7 min-w-0 flex-1 border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
                />
                <button
                  type="button"
                  aria-label="确认重命名"
                  onClick={submitRename}
                  className="flex size-6 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  <Check className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="取消重命名"
                  onClick={() => setEditingId(null)}
                  className="flex size-6 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
            );
          }

          return (
            <div key={collection.id} className="group flex items-center gap-0.5">
              <NavLink
                to={collectionPath(collection.id)}
                title={collection.name}
                className={({ isActive }) => `${itemClass(isActive)} min-w-0`}
              >
                <FolderOpen className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{collection.name}</span>
              </NavLink>
              <button
                type="button"
                aria-label={`重命名合集 ${collection.name}`}
                onClick={() => {
                  setEditingId(collection.id);
                  setDraftName(collection.name);
                  setError(null);
                }}
                className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
              >
                <Pencil className="size-3" aria-hidden />
              </button>
              <button
                type="button"
                aria-label={`删除合集 ${collection.name}`}
                onClick={() => setPendingDelete(collection)}
                className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
              >
                <Trash2 className="size-3" aria-hidden />
              </button>
            </div>
          );
        })}
      </div>

      <div className="shrink-0 border-t border-border px-2 py-2">
        <NavLink to={LIBRARY_SETTINGS_PATH} className={({ isActive }) => itemClass(isActive)}>
          {({ isActive }) => (
            <>
              <Settings className="size-3.5" aria-hidden />
              设置
              {isActive && <span className="sr-only">（当前）</span>}
            </>
          )}
        </NavLink>
        <div className="px-2 pt-2 text-[11px] text-muted-foreground">
          {health.isLoading && "连接服务端…"}
          {health.isError && <span className="text-destructive">服务端未连接</span>}
          {health.data && (
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />v{health.data.version}
            </span>
          )}
        </div>
      </div>

      <TagManager open={tagsOpen} onOpenChange={setTagsOpen} />

      <AlertDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDelete(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除合集「{pendingDelete?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              只删除这个合集本身，合集里的素材不受影响。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (pendingDelete) {
                  deleteMutation.mutate(pendingDelete.id);
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}
