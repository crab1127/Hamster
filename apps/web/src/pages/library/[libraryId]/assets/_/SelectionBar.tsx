import { translate } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Download, FolderPlus, LayoutGrid, MousePointerClick, Trash2 } from "lucide-react";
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
import { assetsApi, boardsApi, virtualFoldersApi } from "@/api/assets";
import type {
  BatchRequest,
  BatchResponse,
  BoardNodeDTO,
  TagDTO,
  VirtualFolderNodeDTO,
} from "@/api/types";
import { queryKeys } from "@assets/_/hooks";
import { useAssetsPaths } from "@assets/_paths";
import { flattenVirtualFolders } from "@assets/_/virtualFolderTree";
import {
  assetSummary,
  defaultSize,
  loadLastBoardId,
  nextZ,
  placementPositions,
  toContent,
} from "@assets/_/boardUtils";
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

/**
 * 多选批量操作面板：常驻在右侧信息面板内（不浮在主区底部）。
 * 打标 / 移标 / 状态 / 虚拟夹 / 导出 / 删除，全部按选中集合分批执行。
 */
export function SelectionBar({
  selectedIds,
  tags,
  virtualFolders = [],
  currentVirtualFolderId,
  onClear,
  onDone,
}: SelectionBarProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  // 被 keepAlive 藏到后台时不抢 Delete 键。
  const keepAliveActive = useKeepAliveActive();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFile, setDeleteFile] = useState(false);
  const [exporting, setExporting] = useState(false);

  const folderOptions = useMemo(() => flattenVirtualFolders(virtualFolders), [virtualFolders]);
  const boardsQuery = useQuery({ queryKey: queryKeys.boards(), queryFn: boardsApi.list });
  const boards = boardsQuery.data ?? [];
  const [targetBoardId, setTargetBoardId] = useState<string>(() => loadLastBoardId() ?? "");
  const effectiveBoardId = boards.some((item) => item.id === targetBoardId)
    ? targetBoardId
    : (boards[0]?.id ?? "");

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
    // 面板会随选择清空而卸载，提示改走 toast，否则用户看不到结果。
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

  /** 批量加入画布：落位在当前内容附近避让排布，完成后跳到画布并聚焦第一个新节点。 */
  const addToBoard = useMutation({
    mutationFn: async (createIfMissing: boolean) => {
      let boardId = effectiveBoardId;
      if (!boardId) {
        if (!createIfMissing) return null;
        const created = await boardsApi.create({ name: translate("新画布") });
        boardId = created.id;
      }
      const [detail, assets] = await Promise.all([
        boardsApi.detail(boardId),
        Promise.all(selectedIds.map((id) => assetsApi.get(id))),
      ]);
      const existing = detail.nodes;
      const center =
        existing.length > 0
          ? {
              x: (Math.min(...existing.map((n) => n.x)) + Math.max(...existing.map((n) => n.x + n.width))) / 2,
              y: (Math.min(...existing.map((n) => n.y)) + Math.max(...existing.map((n) => n.y + n.height))) / 2,
            }
          : { x: 0, y: 0 };
      const size = defaultSize(assets[0]?.kind === "link" ? "link" : "file");
      const positions = placementPositions(assets.length, center, existing, size);
      let z = nextZ(existing);
      const added: BoardNodeDTO[] = assets.map((asset, index) => {
        const nodeType = asset.kind === "link" ? "link" : "file";
        const nodeSize = defaultSize(nodeType);
        return {
          id: crypto.randomUUID(),
          type: nodeType,
          asset: assetSummary(asset),
          x: positions[index].x,
          y: positions[index].y,
          width: nodeSize.width,
          height: nodeSize.height,
          z: z + index,
        };
      });
      await boardsApi.update(boardId, {
        content: toContent([...existing, ...added], detail.edges),
      });
      return { boardId, firstNodeId: added[0]?.id, count: added.length };
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.boards() });
      if (!result) return;
      toast.add({
        title: translate("已加入画布"),
        description: translate("{{p0}} 项", { p0: result.count }),
        type: "success",
      });
      onDone();
      const query = result.firstNodeId
        ? `?${new URLSearchParams({ node: result.firstNodeId }).toString()}`
        : "";
      navigate(`${paths.board(result.boardId)}${query}`);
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
    mutation.isPending ||
    addToFolder.isPending ||
    removeFromFolder.isPending ||
    addToBoard.isPending ||
    exporting;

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
    <aside className="flex h-full min-h-0 w-full flex-col bg-card">
      <header className="flex h-[60px] shrink-0 items-center gap-2 border-b border-border px-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight">
            {translate("已选 {{p0}} 项", { p0: selectedIds.length })}
          </p>
          <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">
            {" "}{translate("多选 · 在右侧面板批量操作")}{" "}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={translate("取消选择")}
          title={translate("清空选择")}
          onClick={onClear}
        >
          <MousePointerClick className="size-4" aria-hidden />
        </Button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs">
        <section className="space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("标签")}</p>
          <div className="grid grid-cols-2 gap-1.5">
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
          </div>
        </section>

        <section className="space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("使用状态")}</p>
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
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none transition-colors focus-visible:border-ring disabled:opacity-50"
          >
            <option value="">{translate("使用状态…")}</option>
            <option value="0">{translate("标为未使用")}</option>
            <option value="1">{translate("标为已使用")}</option>
            <option value="2">{translate("标为已导出")}</option>
          </select>
        </section>

        <section className="space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("虚拟文件夹")}</p>
          <label className="flex h-8 w-full items-center gap-1.5 rounded-md border border-input bg-background px-2">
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
              className="min-w-0 flex-1 bg-transparent text-xs outline-none disabled:opacity-50"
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
              className="w-full"
              disabled={busy}
              onClick={() => removeFromFolder.mutate(currentVirtualFolderId)}
            >
              {" "}{translate("移出当前夹")}{" "}</Button>
          )}
        </section>

        <section className="space-y-1.5 border-t border-border/70 pt-3">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("画布")}</p>
          {boards.length > 0 && (
            <select
              aria-label={translate("选择目标画布")}
              disabled={busy}
              value={effectiveBoardId}
              onChange={(event) => setTargetBoardId(event.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring disabled:opacity-50"
            >
              {boards.map((board) => (
                <option key={board.id} value={board.id}>
                  {board.name}
                </option>
              ))}
            </select>
          )}
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            disabled={busy}
            onClick={() => addToBoard.mutate(boards.length === 0)}
          >
            <LayoutGrid className="size-3.5" aria-hidden />
            {" "}{translate(boards.length === 0 ? "新建画布并加入" : "加入画布")}{" "}</Button>
          {boards.length === 0 && (
            <p className="text-[10px] leading-4 text-muted-foreground">
              {" "}{translate("还没有画布，点上面按钮直接新建一张。")}{" "}</p>
          )}
        </section>

        <section className="space-y-1.5 border-t border-border/70 pt-3">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("其他操作")}</p>
          <div className="flex flex-col gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="w-full"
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
              className="w-full text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="size-3.5" aria-hidden />
              {" "}{translate("删除")}{" "}</Button>
          </div>
        </section>

        {(busy || result || error) && (
          <p className={"text-[11px] leading-4 " + (error ? "text-destructive" : "text-muted-foreground")}>
            {busy ? translate("处理中…") : (error || result)}
          </p>
        )}

        <div className="border-t border-border/70 pt-3">
          <Button variant="outline" size="sm" className="w-full" onClick={onClear}>
            {" "}{translate("清空选择")}{" "}</Button>
        </div>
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
    </aside>
  );
}
