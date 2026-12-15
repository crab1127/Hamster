import { translate } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FolderPlus, Trash2 } from "lucide-react";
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
import { assetsApi, virtualFoldersApi } from "@/api/assets";
import type { BatchRequest, BatchResponse, TagDTO, VirtualFolderNodeDTO } from "@/api/types";
import { queryKeys } from "@assets/_/hooks";
import { flattenVirtualFolders } from "@assets/_/virtualFolderTree";
import { TagPicker } from "@assets/_/tags/TagPicker";
import { chunkIds } from "@/lib/batch";
import { describeError } from "@/lib/errors";
import { isDesktop, pickAssets } from "@/lib/desktop";
import { useKeepAliveActive } from "@/router/keepAlive";

interface SelectionBarProps {
  selectedIds: string[];
  tags: TagDTO[];
  virtualFolders?: VirtualFolderNodeDTO[];
  /** 当前正在浏览的虚拟夹：可「移出」。 */
  currentVirtualFolderId?: string;
  onClear: () => void;
  /** 操作成功：刷新列表由 mutation 做，这里只负责收尾（清空选择）。 */
  onDone: () => void;
}

export function SelectionBar({
  selectedIds,
  tags,
  virtualFolders = [],
  currentVirtualFolderId,
  onClear,
  onDone,
}: SelectionBarProps) {
  const queryClient = useQueryClient();
  // 被 keepAlive 藏到后台时不抢 Delete 键。
  const keepAliveActive = useKeepAliveActive();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFile, setDeleteFile] = useState(false);
  const [exporting, setExporting] = useState(false);

  const folderOptions = useMemo(() => flattenVirtualFolders(virtualFolders), [virtualFolders]);

  const run = async (action: "add_tags" | "remove_tags" | "delete" | "update", extra: Record<string, unknown>) => {
    setError(null);
    setResult(null);

    const chunks = chunkIds(selectedIds);

    let affected = 0;
    let skipped = 0;
    for (const chunk of chunks) {
      const response: BatchResponse = await assetsApi.batch({
        action,
        asset_ids: chunk,
        ...extra,
      } as BatchRequest);
      affected += response.affected;
      skipped += response.skipped;
    }

    await queryClient.invalidateQueries({ queryKey: ["assets"] });
    const summary = `${translate("已处理 {{p0}} 项", { p0: affected })}${skipped > 0 ? translate("，跳过 {{p0}} 项", { p0: skipped }) : ""}`;
    setResult(summary);
    // 选择条会随选择清空而卸载，提示改走 toast，否则用户看不到结果。
    toast.add({ title: translate("批量操作完成"), description: summary, type: "success" });
    onDone();
  };

  const mutation = useMutation({
    mutationFn: (payload: { action: "add_tags" | "remove_tags" | "delete" | "update"; extra: Record<string, unknown> }) =>
      run(payload.action, payload.extra),
    onError: (cause) => setError(describeError(cause)),
  });

  const addToFolder = useMutation({
    mutationFn: async (folderId: string) => {
      const chunks = chunkIds(selectedIds);
      let affected = 0;
      let skipped = 0;
      for (const chunk of chunks) {
        const response = await virtualFoldersApi.addMembers(folderId, chunk);
        affected += response.affected;
        skipped += response.skipped;
      }
      return { affected, skipped };
    },
    onSuccess: async (summary) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.virtualFolders() });
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      const text = `${translate("已加入 {{p0}} 项", { p0: summary.affected })}${summary.skipped > 0 ? translate("，跳过 {{p0}} 项", { p0: summary.skipped }) : ""}`;
      toast.add({ title: translate("已添加到虚拟文件夹"), description: text, type: "success" });
      onDone();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const removeFromFolder = useMutation({
    mutationFn: async (folderId: string) => {
      const chunks = chunkIds(selectedIds);
      let affected = 0;
      let skipped = 0;
      for (const chunk of chunks) {
        const response = await virtualFoldersApi.removeMembers(folderId, chunk);
        affected += response.affected;
        skipped += response.skipped;
      }
      return { affected, skipped };
    },
    onSuccess: async (summary) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.virtualFolders() });
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      const text = `${translate("已移出 {{p0}} 项", { p0: summary.affected })}${summary.skipped > 0 ? translate("，跳过 {{p0}} 项", { p0: summary.skipped }) : ""}`;
      toast.add({ title: translate("已移出虚拟文件夹"), description: text, type: "success" });
      onDone();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  /** 导出到文件夹：桌面端选目录，服务端按虚拟夹分层复制并回写「已导出」。 */
  const handleExport = async () => {
    setError(null);
    if (!isDesktop()) {
      setError(translate("浏览器端不支持导出到文件夹，请在桌面端使用"));
      return;
    }
    const picked = await pickAssets("folders");
    const targetDir = picked[0];
    if (!targetDir) {
      return; // 用户取消
    }
    setExporting(true);
    try {
      let exported = 0;
      let filesWritten = 0;
      let skipped = 0;
      let failed = 0;
      for (const chunk of chunkIds(selectedIds)) {
        const response = await assetsApi.exportAssets({
          asset_ids: chunk,
          target_dir: targetDir,
          mark_exported: true,
        });
        exported += response.exported;
        filesWritten += response.files_written;
        skipped += response.skipped;
        failed += response.failed?.length ?? 0;
      }
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      const summary = `${translate("导出 {{p0}} 项（文件 {{p1}}）", { p0: exported, p1: filesWritten })}${skipped ? translate("，跳过 {{p0}}", { p0: skipped }) : ""}${failed ? translate("，失败 {{p0}}", { p0: failed }) : ""}`;
      setResult(summary);
      toast.add({ title: translate("导出完成"), description: summary, type: "success" });
      onDone();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setExporting(false);
    }
  };

  const busy =
    mutation.isPending || addToFolder.isPending || removeFromFolder.isPending || exporting;

  // 选中状态下按 Delete 直接弹确认框；焦点在输入框里时不抢键。
  useEffect(() => {
    if (!keepAliveActive) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (event.key === "Delete" && !typing) {
        event.preventDefault();
        setDeleteOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keepAliveActive]);

  return (
    <footer className="pointer-events-auto absolute bottom-5 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border border-border bg-popover/95 px-3.5 py-2 text-xs shadow-float backdrop-blur-md">
      <span className="shrink-0 font-medium">{translate("已选 {{p0}} 项", { p0: selectedIds.length })}</span>

      <div className="ml-2 flex items-center gap-1.5">
        <TagPicker
          tags={tags}
          value={[]}
          label={translate("打标")}
          hint={translate("给所有选中项加上这些标签。")}
          disabled={busy}
          onChange={(ids) => {
            if (ids.length > 0) {
              mutation.mutate({ action: "add_tags", extra: { tag_ids: ids } });
            }
          }}
        />
        <TagPicker
          tags={tags}
          value={[]}
          label={translate("移标")}
          hint={translate("从所有选中项上移除这些标签。")}
          disabled={busy}
          onChange={(ids) => {
            if (ids.length > 0) {
              mutation.mutate({ action: "remove_tags", extra: { tag_ids: ids } });
            }
          }}
        />
        <select
          aria-label={translate("批量设置使用状态")}
          disabled={busy}
          defaultValue=""
          onChange={(event) => {
            if (event.target.value === "") {
              return;
            }
            mutation.mutate({
              action: "update",
              extra: { usage_status: Number(event.target.value) },
            });
            event.target.value = "";
          }}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none transition-colors focus-visible:border-ring disabled:opacity-50"
        >
          <option value="">{translate("使用状态…")}</option>
          <option value="0">{translate("标为未使用")}</option>
          <option value="1">{translate("标为已使用")}</option>
          <option value="2">{translate("标为已导出")}</option>
        </select>

        <label className="flex h-8 items-center gap-1 rounded-md border border-input bg-background px-2">
          <FolderPlus className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <select
            aria-label={translate("添加到虚拟文件夹")}
            disabled={busy || folderOptions.length === 0}
            value=""
            onChange={(event) => {
              const folderId = event.target.value;
              if (folderId) {
                addToFolder.mutate(folderId);
              }
              event.target.value = "";
            }}
            className="max-w-[140px] bg-transparent text-xs outline-none disabled:opacity-50"
            title={folderOptions.length === 0 ? translate("先在侧栏新建虚拟文件夹") : translate("添加到虚拟文件夹")}
          >
            <option value="">{translate("加入虚拟夹…")}</option>
            {folderOptions.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {"··".repeat(folder.depth)}
                {folder.depth > 0 ? " " : ""}
                {folder.name}
              </option>
            ))}
          </select>
        </label>

        {currentVirtualFolderId && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => removeFromFolder.mutate(currentVirtualFolderId)}
          >
            {" "}{translate("移出当前夹")}{" "}</Button>
        )}

        <Button
          variant="outline"
          size="sm"
          disabled={busy || !isDesktop()}
          title={
            isDesktop()
              ? translate("导出到文件夹（按虚拟夹分层，成功的自动标为已导出）")
              : translate("浏览器端不支持导出到文件夹，请在桌面端使用")
          }
          onClick={() => void handleExport()}
        >
          <Download className="size-3.5" aria-hidden />
          {" "}{translate("导出")}{" "}</Button>

        <Button
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          disabled={busy}
          onClick={() => setDeleteOpen(true)}
        >
          <Trash2 className="size-3.5" aria-hidden />
          {" "}{translate("删除")}{" "}</Button>
      </div>

      <div className="ml-auto flex items-center gap-3">
        {busy && <span className="text-muted-foreground">{translate("处理中…")}</span>}
        {result && <span className="text-muted-foreground">{result}</span>}
        {error && <span className="text-destructive">{error}</span>}
        <Button variant="ghost" size="sm" onClick={onClear}>
          {" "}{translate("清空选择")}{" "}</Button>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{translate("删除选中的")}{" "}{selectedIds.length} {" "}{translate("项？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("默认只从库里移除索引，磁盘文件保留。勾选下面一项才会真的删文件，且不可恢复。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-center gap-2 py-1 text-xs">
            <input
              type="checkbox"
              checked={deleteFile}
              onChange={(event) => setDeleteFile(event.target.checked)}
              className="size-3.5"
            />
            {" "}{translate("同时删除磁盘上的源文件")}{" "}</label>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setDeleteFile(false)}>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() => {
                mutation.mutate({ action: "delete", extra: { delete_file: deleteFile } });
                setDeleteOpen(false);
                setDeleteFile(false);
              }}
            >
              {deleteFile ? translate("删除素材与文件") : translate("仅从库中移除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </footer>
  );
}
