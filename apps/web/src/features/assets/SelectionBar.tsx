import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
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
import { assetsApi } from "@/api/assets";
import type { BatchRequest, BatchResponse, TagDTO } from "@/api/types";
import { TagPicker } from "@/features/tags/TagPicker";
import { describeError } from "@/lib/errors";

/** 服务端单次批量上限；超了就分批发，不静默截断。 */
const BATCH_LIMIT = 500;

interface SelectionBarProps {
  selectedIds: string[];
  tags: TagDTO[];
  onClear: () => void;
  /** 操作成功：刷新列表由 mutation 做，这里只负责收尾（清空选择）。 */
  onDone: () => void;
}

export function SelectionBar({ selectedIds, tags, onClear, onDone }: SelectionBarProps) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFile, setDeleteFile] = useState(false);

  const run = async (action: "add_tags" | "remove_tags" | "delete" | "update", extra: Record<string, unknown>) => {
    setError(null);
    setResult(null);

    const chunks: string[][] = [];
    for (let index = 0; index < selectedIds.length; index += BATCH_LIMIT) {
      chunks.push(selectedIds.slice(index, index + BATCH_LIMIT));
    }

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
    const summary = `已处理 ${affected} 项${skipped > 0 ? `，跳过 ${skipped} 项` : ""}`;
    setResult(summary);
    // 选择条会随选择清空而卸载，提示改走 toast，否则用户看不到结果。
    toast.add({ title: "批量操作完成", description: summary, type: "success" });
    onDone();
  };

  const mutation = useMutation({
    mutationFn: (payload: { action: "add_tags" | "remove_tags" | "delete" | "update"; extra: Record<string, unknown> }) =>
      run(payload.action, payload.extra),
    onError: (cause) => setError(describeError(cause)),
  });

  const busy = mutation.isPending;

  // 选中状态下按 Delete 直接弹确认框；焦点在输入框里时不抢键。
  useEffect(() => {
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
  }, []);

  return (
    <footer className="flex h-11 shrink-0 items-center gap-2 border-t border-border bg-muted/40 px-4 text-xs">
      <span className="font-medium">已选 {selectedIds.length} 项</span>

      <div className="ml-2 flex items-center gap-1.5">
        <TagPicker
          tags={tags}
          value={[]}
          label="打标"
          hint="给所有选中项加上这些标签。"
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
          label="移标"
          hint="从所有选中项上移除这些标签。"
          disabled={busy}
          onChange={(ids) => {
            if (ids.length > 0) {
              mutation.mutate({ action: "remove_tags", extra: { tag_ids: ids } });
            }
          }}
        />
        <select
          aria-label="批量设置使用状态"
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
          className="h-8 border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring disabled:opacity-50"
        >
          <option value="">使用状态…</option>
          <option value="0">标为未使用</option>
          <option value="1">标为已使用</option>
          <option value="2">标为已导出</option>
        </select>

        <Button
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          disabled={busy}
          onClick={() => setDeleteOpen(true)}
        >
          <Trash2 className="size-3.5" aria-hidden />
          删除
        </Button>
      </div>

      <div className="ml-auto flex items-center gap-3">
        {busy && <span className="text-muted-foreground">处理中…</span>}
        {result && <span className="text-muted-foreground">{result}</span>}
        {error && <span className="text-destructive">{error}</span>}
        <Button variant="ghost" size="sm" onClick={onClear}>
          清空选择
        </Button>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除选中的 {selectedIds.length} 项？</AlertDialogTitle>
            <AlertDialogDescription>
              默认只从库里移除索引，磁盘文件保留。勾选下面一项才会真的删文件，且不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-center gap-2 py-1 text-xs">
            <input
              type="checkbox"
              checked={deleteFile}
              onChange={(event) => setDeleteFile(event.target.checked)}
              className="size-3.5"
            />
            同时删除磁盘上的源文件
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setDeleteFile(false)}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() => {
                mutation.mutate({ action: "delete", extra: { delete_file: deleteFile } });
                setDeleteOpen(false);
                setDeleteFile(false);
              }}
            >
              {deleteFile ? "删除素材与文件" : "仅从库中移除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </footer>
  );
}
