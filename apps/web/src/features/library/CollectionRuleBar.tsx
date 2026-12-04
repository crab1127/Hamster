import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { Button } from "@hdm/ui/components/button";
import { collectionsApi } from "@/api/assets";
import type { CollectionDTO, FilterCondition, TagDTO } from "@/api/types";
import { queryKeys } from "@/features/assets/hooks";
import { FilterPanel } from "@/features/search/FilterPanel";
import { describeFilterCondition } from "@/features/search/describeFilter";
import {
  EMPTY_FILTER,
  conditionToFilter,
  filterToCondition,
  type LibraryFilter,
} from "@/features/search/filters";
import { describeError } from "@/lib/errors";

interface CollectionRuleBarProps {
  collection: CollectionDTO;
  tags: TagDTO[];
  tagsLoading?: boolean;
}

/**
 * 集合条件摘要 + 编辑规则（改的是集合定义，不是 URL 附加条件）。
 */
export function CollectionRuleBar({ collection, tags, tagsLoading }: CollectionRuleBarProps) {
  const queryClient = useQueryClient();
  const summary = useMemo(
    () => describeFilterCondition(collection.filter),
    [collection.filter],
  );

  const [editOpen, setEditOpen] = useState(false);
  const [draft, setDraft] = useState<LibraryFilter>(EMPTY_FILTER);
  const [keepPath, setKeepPath] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editOpen) {
      return;
    }
    setDraft(conditionToFilter(collection.filter));
    setKeepPath(Boolean(collection.filter.path_prefix));
    setError(null);
  }, [collection.filter, editOpen]);

  const updateMutation = useMutation({
    mutationFn: (filter: FilterCondition) =>
      collectionsApi.update(collection.id, { filter }),
    onSuccess: () => {
      setEditOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections() });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const save = () => {
    const next = filterToCondition(draft);
    if (keepPath && collection.filter.path_prefix) {
      next.path_prefix = collection.filter.path_prefix;
      next.include_subfolders = collection.filter.include_subfolders ?? true;
    }
    updateMutation.mutate(next);
  };

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-4 py-1.5 text-[11px]">
        <span className="shrink-0 text-muted-foreground">合集规则</span>
        <span className="truncate font-medium">{collection.name}</span>
        {summary.length === 0 ? (
          <span className="text-muted-foreground">（无条件 = 全部素材）</span>
        ) : (
          <span className="min-w-0 truncate text-muted-foreground" title={summary.join("；")}>
            {summary.join("；")}
          </span>
        )}
        <span className="hidden text-muted-foreground sm:inline">
          （下方筛选只在本合集内叠加，不会改规则）
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7"
          onClick={() => setEditOpen(true)}
        >
          <Pencil className="size-3.5" aria-hidden />
          编辑规则
        </Button>
        <Button variant="ghost" size="sm" className="h-7" disabled title="后续接入">
          <Sparkles className="size-3.5" aria-hidden />
          AI 建议
        </Button>
      </div>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>编辑合集规则</DialogTitle>
            <DialogDescription>
              保存后立即生效。这里改的是合集定义，不是当前页的临时筛选。
            </DialogDescription>
          </DialogHeader>

          <FilterPanel
            filter={draft}
            tags={tags}
            tagsLoading={tagsLoading}
            onChange={(patch) => setDraft((previous) => ({ ...previous, ...patch }))}
            onReset={() => setDraft(EMPTY_FILTER)}
          />

          {collection.filter.path_prefix && (
            <label className="flex items-start gap-2 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={keepPath}
                onChange={(event) => setKeepPath(event.target.checked)}
                className="mt-0.5 size-3.5"
              />
              <span>
                保留路径限制：
                <span className="break-all text-foreground">{collection.filter.path_prefix}</span>
              </span>
            </label>
          )}

          {error && <p className="text-[11px] text-destructive">{error}</p>}

          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button disabled={updateMutation.isPending} onClick={save}>
              {updateMutation.isPending ? "保存中…" : "保存规则"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
