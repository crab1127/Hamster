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
import type { AssetDTO, DuplicateGroup } from "@/api/types";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import { assetsApi } from "@/api/assets";
import { FileIcon } from "@/components/FileIcon";
import { useDuplicateGroups } from "@assets/_/hooks";
import { chunkIds } from "@/lib/batch";
import { describeError } from "@/lib/errors";
import { formatBytes, formatDate } from "@/lib/format";

const PAGE_SIZE = 20;
const MAX_ITEMS_PER_GROUP = 10;

interface PendingDelete {
  group: DuplicateGroup;
  keepId: string;
  ids: string[];
}

/**
 * 重复检测页：只按 `full_hash` 分组（不做感知相似）。
 * 每组预选第一条为“保留项”，其余走批量删除；默认只从库移除，勾了才删磁盘文件。
 * `embedded`：嵌在设置页时用 div、弱化页头，避免双重 `<main>` / 标题。
 */
export function DuplicatesView({ embedded = false }: { embedded?: boolean } = {}) {
  const baseUrl = useApiBaseUrl();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [keepByHash, setKeepByHash] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<PendingDelete | null>(null);
  const [deleteFile, setDeleteFile] = useState(false);
  const Root = embedded ? "div" : "main";

  const query = useDuplicateGroups(page, PAGE_SIZE);
  const groups = useMemo(() => query.data?.groups ?? [], [query.data]);
  const totalGroups = query.data?.total_groups ?? 0;
  const wastedBytes = query.data?.wasted_bytes ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalGroups / PAGE_SIZE));

  const keepFor = (group: DuplicateGroup): string =>
    keepByHash[group.full_hash] ?? group.items[0]?.id ?? "";

  const deleteMutation = useMutation({
    mutationFn: async ({ ids, deleteFile }: { ids: string[]; deleteFile: boolean }) => {
      let affected = 0;
      let skipped = 0;
      for (const chunk of chunkIds(ids)) {
        const response = await assetsApi.batch({ action: "delete", asset_ids: chunk, delete_file: deleteFile });
        affected += response.affected;
        skipped += response.skipped;
      }
      return { affected, skipped };
    },
    onSuccess: ({ affected, skipped }) => {
      const summary = `${translate("已移除 {{p0}} 个副本", { p0: affected })}${skipped > 0 ? translate("，跳过 {{p0}} 个", { p0: skipped }) : ""}`;
      toast.add({ title: translate("重复文件处理完成"), description: summary, type: "success" });
      setPending(null);
      setDeleteFile(false);
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    },
    onError: (cause) => {
      toast.add({ title: translate("处理失败"), description: describeError(cause), type: "error" });
      setPending(null);
      setDeleteFile(false);
    },
  });

  const openDelete = (group: DuplicateGroup) => {
    const keepId = keepFor(group);
    const ids = group.items.filter((item) => item.id !== keepId).map((item) => item.id);
    if (ids.length === 0) {
      return;
    }
    setDeleteFile(false);
    setPending({ group, keepId, ids });
  };

  return (
    <Root className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-sm">
        <div className="min-w-0">
          {!embedded && <h1 className="text-[15px] font-semibold tracking-tight">{translate("重复文件")}</h1>}
          <p className="text-[11px] text-muted-foreground">
            {query.isLoading
              ? translate("加载中…")
              : translate("共 {{p0}} 组 · 可节省 {{p1}} · 只按内容哈希（full_hash）判定", { p0: totalGroups, p1: formatBytes(wastedBytes) })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
          <span>
            {" "}{translate("第")}{" "}{page} / {totalPages} {" "}{translate("页")}{" "}</span>
          <Button variant="outline" size="sm" disabled={page <= 1 || query.isLoading} onClick={() => setPage((p) => p - 1)}>
            {" "}{translate("上一页")}{" "}</Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages || query.isLoading}
            onClick={() => setPage((p) => p + 1)}
          >
            {" "}{translate("下一页")}{" "}</Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {query.isLoading && <p className="text-xs text-muted-foreground">{translate("加载重复分组…")}</p>}
        {query.error && (
          <div className="flex items-center gap-2 text-xs text-destructive">
            <span>{translate("加载失败：")}{describeError(query.error)}</span>
            <button type="button" className="underline" onClick={() => void query.refetch()}>
              {" "}{translate("重试")}{" "}</button>
          </div>
        )}
        {!query.isLoading && !query.error && groups.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
            <p className="text-sm font-medium">{translate("没有发现完全重复的素材")}</p>
            <p className="text-xs text-muted-foreground">{translate("只按 full_hash 判定内容完全相同的文件，不做感知相似匹配。")}</p>
          </div>
        )}

        {groups.map((group) => {
          const keepId = keepFor(group);
          const duplicateCount = group.items.length - 1;
          return (
            <section key={group.full_hash} className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-4 py-2.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                  <span className="font-mono">{translate("哈希")}{" "}{group.full_hash.slice(0, 12)}…</span>
                  <span>{group.items.length} {" "}{translate("个文件")}</span>
                  <span>{translate("单项")}{" "}{formatBytes(group.file_size ?? group.items[0]?.file_size)}</span>
                  <span>{translate("可省")}{" "}{formatBytes((group.file_size ?? group.items[0]?.file_size ?? 0) * duplicateCount)}</span>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={duplicateCount === 0 || deleteMutation.isPending}
                  onClick={() => openDelete(group)}
                >
                  {" "}{translate("删除其余")}{" "}{duplicateCount} {" "}{translate("个副本")}{" "}</Button>
              </div>

              {group.items.length > MAX_ITEMS_PER_GROUP && (
                <p className="border-b border-border px-3 py-1 text-[11px] text-amber-600">
                  {" "}{translate("每组最多展示")}{" "}{MAX_ITEMS_PER_GROUP} {" "}{translate("条；服务端按 full_hash 分组，不做感知相似。")}{" "}</p>
              )}

              <ul className="divide-y divide-border">
                {group.items.map((item) => (
                  <DuplicateRow
                    key={item.id}
                    item={item}
                    baseUrl={baseUrl}
                    kept={item.id === keepId}
                    onKeep={() => setKeepByHash((previous) => ({ ...previous, [group.full_hash]: item.id }))}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{translate("删除")}{" "}{pending?.ids.length ?? 0} {" "}{translate("个重复副本？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("保留项不会被删除。默认只从库中移除索引，磁盘文件保留；勾选下面一项才会真的从磁盘删除")}{" "}{pending ? translate(" {{p0}} 个文件", { p0: pending.ids.length }) : ""}{translate("，且不可恢复。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-center gap-2 py-1 text-xs">
            <input
              type="checkbox"
              checked={deleteFile}
              onChange={(event) => setDeleteFile(event.target.checked)}
              className="size-3.5"
            />
            {" "}{translate("同时删除磁盘上的源文件（不可恢复）")}{" "}</label>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setDeleteFile(false)}>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (pending) {
                  deleteMutation.mutate({ ids: pending.ids, deleteFile });
                }
              }}
            >
              {deleteFile ? translate("删除素材与文件") : translate("仅从库中移除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Root>
  );
}

function DuplicateRow({
  item,
  baseUrl,
  kept,
  onKeep,
}: {
  item: AssetDTO;
  baseUrl: string | undefined;
  kept: boolean;
  onKeep: () => void;
}) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <button
        type="button"
        onClick={onKeep}
        aria-label={translate("保留 {{p0}}", { p0: item.file_name })}
        className={`flex size-7 shrink-0 items-center justify-center border text-xs ${
          kept ? "border-emerald-500 bg-emerald-500/10 text-emerald-600" : "border-input text-muted-foreground"
        }`}
        title={kept ? translate("当前保留项") : translate("设为保留项")}
      >
        {kept ? translate("保") : translate("留")}
      </button>
      {item.has_thumbnail && baseUrl ? (
        <img
          src={assetsApi.thumbnailUrl(baseUrl, item.id, "small")}
          alt=""
          className="size-10 shrink-0 border border-border object-cover"
        />
      ) : (
        <FileIcon asset={item} className="size-10 shrink-0 border border-border" />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{item.file_name}</p>
        <p className="truncate text-[11px] text-muted-foreground" title={item.file_path}>
          {item.file_path} · {formatBytes(item.file_size)} · {formatDate(item.created_at)}
        </p>
      </div>
      <span className={`shrink-0 text-[11px] ${kept ? "text-emerald-600" : "text-destructive"}`}>
        {kept ? translate("保留") : translate("待删除")}
      </span>
    </li>
  );
}

/** `/settings/duplicates` 路由页：设置页内嵌模式。 */
export default function DuplicatesPage() {
  return <DuplicatesView embedded />;
}
