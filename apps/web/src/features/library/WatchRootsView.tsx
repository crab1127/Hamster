import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { Button } from "@hdm/ui/components/button";
import { ApiError } from "@/api/client";
import { watchRootsApi } from "@/api/assets";
import type { WatchRootDTO } from "@/api/types";
import { useWatchRoots } from "@/features/assets/hooks";
import { isDesktop, pickAssets } from "@/lib/desktop";
import { describeError } from "@/lib/errors";
import { formatDate } from "@/lib/format";

/** 把后端错误码映射成给用户看的文案；其余错误回退到后端 message。 */
function explainWatchError(cause: unknown): string {
  if (cause instanceof ApiError && cause.code === "DUPLICATE_WATCH_ROOT") {
    return "该目录已在监控中";
  }
  if (cause instanceof ApiError && cause.code === "INVALID_PATH") {
    return cause.message; // 目录不存在 / 不是目录 / 数据目录不允许，后端已写明
  }
  return describeError(cause);
}

/**
 * 监控目录管理页：只管“根”，不展示已入库素材。
 * 删除只停监控，不动素材与磁盘文件；素材刷新走既有 watch://changed → SSE。
 */
export function WatchRootsView() {
  const queryClient = useQueryClient();
  const query = useWatchRoots();
  const roots = query.data ?? [];
  const desktop = isDesktop();

  const [pathInput, setPathInput] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<WatchRootDTO | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["watch-roots"] });

  const createMutation = useMutation({
    mutationFn: (path: string) => watchRootsApi.create({ path, recursive }),
    onSuccess: () => {
      setPathInput("");
      setError(null);
      void refresh();
    },
    onError: (cause) => setError(explainWatchError(cause)),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => watchRootsApi.remove(id),
    onSuccess: () => {
      setPendingRemove(null);
      setError(null);
      void refresh();
    },
    onError: (cause) => {
      setPendingRemove(null);
      setError(describeError(cause));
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

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-sm">
        <div className="min-w-0">
          <h1 className="text-[15px] font-semibold tracking-tight">监控目录</h1>
          <p className="text-[11px] text-muted-foreground">
            往这些目录里增删素材会自动同步到库里（只管理监控根，不展示素材）。
          </p>
        </div>
        {desktop && (
          <Button size="sm" disabled={createMutation.isPending} onClick={() => void addFromDialog()}>
            选择目录
          </Button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mb-4 border border-border p-3">
          <p className="mb-2 text-xs font-medium">添加监控目录</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  addFromInput();
                }
              }}
              placeholder="输入文件夹绝对路径，例如 C:/media/inbox"
              aria-label="监控目录路径"
              className="h-8 min-w-0 flex-1 border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
            />
            <label className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={recursive}
                onChange={(event) => setRecursive(event.target.checked)}
                className="size-3.5"
              />
              含子目录
            </label>
            <Button size="sm" disabled={!pathInput.trim() || createMutation.isPending} onClick={addFromInput}>
              {createMutation.isPending ? "添加中…" : "添加"}
            </Button>
          </div>
          {!desktop && (
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              浏览器里没有原生目录对话框，请手动输入绝对路径。
            </p>
          )}
          {error && <p className="mt-1.5 text-[11px] text-destructive">{error}</p>}
        </div>

        {query.isLoading && <p className="text-xs text-muted-foreground">加载监控目录…</p>}
        {query.error && (
          <div className="flex items-center gap-2 text-xs text-destructive">
            <span>加载失败：{describeError(query.error)}</span>
            <button type="button" className="underline" onClick={() => void query.refetch()}>
              重试
            </button>
          </div>
        )}
        {!query.isLoading && !query.error && roots.length === 0 && (
          <p className="text-xs text-muted-foreground">还没有监控目录。添加后，往目录里丢素材会自动入库。</p>
        )}

        <ul className="divide-y divide-border border border-border">
          {roots.map((root) => (
            <li key={root.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium" title={root.path}>
                  {root.path}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {root.recursive ? "含子目录" : "仅本层"} · 添加于 {formatDate(root.created_at)}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 text-destructive hover:text-destructive"
                disabled={removeMutation.isPending}
                onClick={() => setPendingRemove(root)}
              >
                停止监控
              </Button>
            </li>
          ))}
        </ul>
      </div>

      <AlertDialog open={Boolean(pendingRemove)} onOpenChange={(open) => !open && setPendingRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>停止监控「{pendingRemove?.path}」？</AlertDialogTitle>
            <AlertDialogDescription>
              只停止监控这个目录，不删除已入库素材，也不删磁盘文件。之后往该目录丢文件不会再自动入库。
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
    </main>
  );
}
