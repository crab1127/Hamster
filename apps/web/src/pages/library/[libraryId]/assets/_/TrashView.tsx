import { translate } from "@/i18n";
import { useMemo, useState } from "react";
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
import { toast } from "@hdm/ui/components/toast";
import { ApiError } from "@/api/client";
import { assetsApi, trashApi } from "@/api/assets";
import type { AssetDTO } from "@/api/types";
import { FileIcon } from "@/components/FileIcon";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import { useTrash } from "@assets/_/hooks";
import { useAssetsUiStore } from "@assets/_/selectionStore";
import { describeError } from "@/lib/errors";
import { formatBytes, formatDate } from "@/lib/format";

const PAGE_SIZE = 50;

type PendingAction =
  | { kind: "purge"; asset: AssetDTO }
  | { kind: "empty" };

/**
 * 回收站：还原 / 彻底删除 / 清空。
 * 彻底删除默认只删库记录；勾选后才删磁盘文件。
 */
export function TrashView() {
  const baseUrl = useApiBaseUrl();
  const queryClient = useQueryClient();
  const setTarget = useAssetsUiStore((state) => state.setTarget);
  const setInspectorOpen = useAssetsUiStore((state) => state.setInspectorOpen);
  const target = useAssetsUiStore((state) => state.target);
  const activeTrashId = target.kind === "trash" ? target.asset.id : null;
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [deleteFile, setDeleteFile] = useState(false);

  const query = useTrash(page, PAGE_SIZE);
  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["assets"] });
  };

  const restoreMutation = useMutation({
    mutationFn: (id: string) => assetsApi.restore(id),
    onSuccess: (asset) => {
      toast.add({ title: translate("已还原"), description: asset.file_name, type: "success" });
      invalidate();
    },
    onError: (cause) => {
      if (cause instanceof ApiError && cause.code === "ASSET_PATH_CONFLICT") {
        toast.add({
          title: translate("无法还原"),
          description: translate("同路径已有活跃素材，请先处理冲突后再还原。"),
          type: "error",
        });
        return;
      }
      toast.add({ title: translate("还原失败"), description: describeError(cause), type: "error" });
    },
  });

  const purgeMutation = useMutation({
    mutationFn: async ({ id, deleteFile }: { id: string; deleteFile: boolean }) => {
      await trashApi.purge(id, deleteFile);
    },
    onSuccess: () => {
      toast.add({ title: translate("已彻底删除"), type: "success" });
      setPending(null);
      setDeleteFile(false);
      invalidate();
    },
    onError: (cause) => {
      toast.add({ title: translate("删除失败"), description: describeError(cause), type: "error" });
      setPending(null);
      setDeleteFile(false);
    },
  });

  const emptyMutation = useMutation({
    mutationFn: (deleteFile: boolean) => trashApi.empty(deleteFile),
    onSuccess: (result) => {
      toast.add({
        title: translate("回收站已清空"),
        description: translate("已清除 {{p0}} 项", { p0: result.purged }),
        type: "success",
      });
      setPending(null);
      setDeleteFile(false);
      setPage(1);
      invalidate();
    },
    onError: (cause) => {
      toast.add({ title: translate("清空失败"), description: describeError(cause), type: "error" });
      setPending(null);
      setDeleteFile(false);
    },
  });

  const busy = restoreMutation.isPending || purgeMutation.isPending || emptyMutation.isPending;

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-sm">
        <div className="min-w-0">
          <h1 className="text-[15px] font-semibold tracking-tight">{translate("回收站")}</h1>
          <p className="text-[11px] text-muted-foreground">
            {query.isLoading
              ? translate("加载中…")
              : translate("共 {{p0}} 项 · 软删除可还原；彻底删除默认只清库记录", { p0: total })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[11px] text-muted-foreground">
            {" "}{translate("第")}{" "}{page} / {totalPages} {" "}{translate("页")}{" "}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1 || query.isLoading}
            onClick={() => setPage((value) => value - 1)}
          >
            {" "}{translate("上一页")}{" "}</Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages || query.isLoading}
            onClick={() => setPage((value) => value + 1)}
          >
            {" "}{translate("下一页")}{" "}</Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={total === 0 || busy}
            onClick={() => {
              setDeleteFile(false);
              setPending({ kind: "empty" });
            }}
          >
            {" "}{translate("清空回收站")}{" "}</Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
        {query.isLoading && <p className="text-xs text-muted-foreground">{translate("加载回收站…")}</p>}
        {query.error && (
          <div className="flex items-center gap-2 text-xs text-destructive">
            <span>{translate("加载失败：")}{describeError(query.error)}</span>
            <button type="button" className="underline" onClick={() => void query.refetch()}>
              {" "}{translate("重试")}{" "}</button>
          </div>
        )}
        {!query.isLoading && !query.error && items.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
            <p className="text-sm font-medium">{translate("回收站是空的")}</p>
            <p className="text-xs text-muted-foreground">{translate("删除素材后会出现在这里，可还原或彻底清除。")}</p>
          </div>
        )}

        {items.map((asset) => (
          <article
            key={asset.id}
            role="button"
            tabIndex={0}
            aria-pressed={activeTrashId === asset.id}
            onClick={() => {
              setTarget({ kind: "trash", asset });
              setInspectorOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setTarget({ kind: "trash", asset });
                setInspectorOpen(true);
              }
            }}
            className={
              "flex cursor-pointer items-center gap-3 border px-3 py-2 transition-colors " +
              (activeTrashId === asset.id
                ? "border-primary/40 bg-primary/5"
                : "border-border hover:bg-muted/40")
            }
          >
            {asset.has_thumbnail && baseUrl ? (
              <img
                src={assetsApi.thumbnailUrl(baseUrl, asset.id, "small")}
                alt=""
                className="size-12 shrink-0 border border-border object-cover"
              />
            ) : (
              <FileIcon asset={asset} className="size-12 shrink-0 border border-border" />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium">{asset.file_name}</p>
              <p className="truncate text-[11px] text-muted-foreground" title={asset.file_path}>
                {asset.file_path}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {formatBytes(asset.file_size)}
                {asset.deleted_at ? translate(" · 删除于 {{p0}}", { p0: formatDate(asset.deleted_at) }) : ""}
              </p>
            </div>
            <div
              className="flex shrink-0 gap-1.5"
              onClick={(event) => event.stopPropagation()}
            >
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => restoreMutation.mutate(asset.id)}
              >
                {" "}{translate("还原")}{" "}</Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setDeleteFile(false);
                  setPending({ kind: "purge", asset });
                }}
              >
                {" "}{translate("彻底删除")}{" "}</Button>
            </div>
          </article>
        ))}
      </div>

      <AlertDialog
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open) {
            setPending(null);
            setDeleteFile(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.kind === "empty"
                ? translate("清空回收站？")
                : translate("彻底删除「{{p0}}」？", { p0: pending?.kind === "purge" ? pending.asset.file_name : "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.kind === "empty"
                ? translate("将永久移除回收站中的 {{p0}} 项，不可还原。", { p0: total })
                : translate("将从库中永久移除该记录，不可还原。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={deleteFile}
              onChange={(event) => setDeleteFile(event.target.checked)}
              className="size-3.5"
            />
            {" "}{translate("同时删除磁盘上的源文件")}{" "}{deleteFile && pending?.kind === "purge" ? translate("（危险）") : ""}
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (pending?.kind === "empty") {
                  emptyMutation.mutate(deleteFile);
                } else if (pending?.kind === "purge") {
                  purgeMutation.mutate({ id: pending.asset.id, deleteFile });
                }
              }}
            >
              {deleteFile ? translate("删除库记录与文件") : translate("只删除库记录")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
