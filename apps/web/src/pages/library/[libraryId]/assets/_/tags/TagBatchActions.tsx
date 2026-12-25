import { translate } from "@/i18n";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Trash2 } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { tagsApi } from "@/api/assets";
import type { TagDTO } from "@/api/types";
import { queryKeys } from "@assets/_/hooks";
import { describeError } from "@/lib/errors";
import { useKeepAliveActive } from "@/router/keepAlive";

interface TagBatchActionsProps {
  /** 操作的标签集合：单选详情传单项，多选批量面板传全部选中项。 */
  selectedIds: string[];
  tags: TagDTO[];
  /** 操作成功后收尾（清空选择）。 */
  onDone: () => void;
}

type PanelMode = null | "move" | "delete";

/** 标签操作区（移动关联 / 删除）：右侧单选详情与多选批量面板共用。 */
export function TagBatchActions({ selectedIds, tags, onDone }: TagBatchActionsProps) {
  const queryClient = useQueryClient();
  const keepAliveActive = useKeepAliveActive();
  const [panel, setPanel] = useState<PanelMode>(null);
  const [targetId, setTargetId] = useState("");
  const [deleteMode, setDeleteMode] = useState<"tag" | "assoc">("tag");
  const [error, setError] = useState<string | null>(null);

  const selected = new Set(selectedIds);
  const moveTargets = tags.filter((tag) => !selected.has(tag.id));

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.tags() });
    await queryClient.invalidateQueries({ queryKey: ["assets"] });
  };

  const mergeMutation = useMutation({
    mutationFn: () =>
      tagsApi.merge({
        source_ids: selectedIds,
        target_id: targetId,
      }),
    onSuccess: async (response) => {
      await refresh();
      toast.add({
        title: translate("关联已移动"),
        description: translate("迁移 {{p0}} 条关联，删除 {{p1}} 个标签", {
          p0: response.moved,
          p1: response.deleted_sources,
        }),
        type: "success",
      });
      setError(null);
      setPanel(null);
      setTargetId("");
      onDone();
    },
    onError: (cause) => {
      const text = describeError(cause);
      setError(text);
      toast.add({ title: translate("移动失败"), description: text, type: "error" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (deleteMode === "assoc") {
        let cleared = 0;
        for (const id of selectedIds) {
          const response = await tagsApi.clearAssociations(id);
          cleared += response.cleared;
        }
        return { kind: "assoc" as const, cleared, removed: 0 };
      }
      for (const id of selectedIds) {
        await tagsApi.remove(id);
      }
      return { kind: "tag" as const, cleared: 0, removed: selectedIds.length };
    },
    onSuccess: async (summary) => {
      await refresh();
      toast.add({
        title: summary.kind === "tag" ? translate("标签已删除") : translate("关联已清除"),
        description:
          summary.kind === "tag"
            ? translate("删除 {{p0}} 个标签（素材保留）", { p0: summary.removed })
            : translate("解除 {{p0}} 条关联", { p0: summary.cleared }),
        type: "success",
      });
      setError(null);
      setPanel(null);
      setDeleteMode("tag");
      onDone();
    },
    onError: (cause) => {
      const text = describeError(cause);
      setError(text);
      toast.add({ title: translate("删除失败"), description: text, type: "error" });
    },
  });

  const busy = mergeMutation.isPending || deleteMutation.isPending;

  // 选中标签时按 Delete 打开删除确认区；焦点在输入框里时不抢键。
  useEffect(() => {
    if (!keepAliveActive) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (event.key === "Delete" && !typing) {
        event.preventDefault();
        setPanel("delete");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keepAliveActive]);

  return (
    <>
      <section className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">{translate("移动关联")}</p>
        {panel === "move" ? (
          <div className="space-y-2">
            <select
              aria-label={translate("目标标签")}
              value={targetId}
              onChange={(event) => setTargetId(event.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring"
            >
              <option value="">{translate("选择目标标签…")}</option>
              {moveTargets.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
            {moveTargets.length === 0 && (
              <p className="text-[11px] text-muted-foreground">
                {translate("需要至少一个未选中的目标标签")}
              </p>
            )}
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                disabled={busy || !targetId || moveTargets.length === 0}
                onClick={() => mergeMutation.mutate()}
              >
                {" "}{translate("确认移动")}{" "}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel(null)}>
                {" "}{translate("取消")}{" "}</Button>
            </div>
          </div>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            disabled={busy || tags.length < 2}
            onClick={() => {
              setError(null);
              setTargetId("");
              setPanel("move");
            }}
          >
            <ArrowLeftRight className="size-3.5" aria-hidden />
            {" "}{translate("移动关联")}{" "}</Button>
        )}
      </section>

      <section className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">{translate("其他操作")}</p>
        {panel === "delete" ? (
          <div className="space-y-2">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="tag-delete-mode"
                checked={deleteMode === "tag"}
                onChange={() => setDeleteMode("tag")}
              />
              {" "}{translate("删除标签（顺带解除关联）")}{" "}</label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="tag-delete-mode"
                checked={deleteMode === "assoc"}
                onChange={() => setDeleteMode("assoc")}
              />
              {" "}{translate("仅清除关联（保留标签）")}{" "}</label>
            <div className="flex items-center gap-1.5">
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => deleteMutation.mutate()}
              >
                {" "}{translate("确认")}{" "}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel(null)}>
                {" "}{translate("取消")}{" "}</Button>
            </div>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-destructive hover:text-destructive"
            disabled={busy}
            onClick={() => {
              setError(null);
              setPanel("delete");
            }}
          >
            <Trash2 className="size-3.5" aria-hidden />
            {" "}{translate("删除")}{" "}</Button>
        )}
      </section>

      {(busy || error) && (
        <p className={"text-[11px] leading-4 " + (error ? "text-destructive" : "text-muted-foreground")}>
          {busy ? translate("处理中…") : error}
        </p>
      )}
    </>
  );
}
