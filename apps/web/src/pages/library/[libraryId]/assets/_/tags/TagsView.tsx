import { translate } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { toast } from "@hdm/ui/components/toast";
import { ApiError } from "@/api/client";
import { tagsApi } from "@/api/assets";
import type { TagDTO } from "@/api/types";
import { queryKeys, useTags } from "@assets/_/hooks";
import { useAssetsUiStore } from "@assets/_/selectionStore";
import { useMarqueeSelection, type MarqueeItemRect } from "@assets/_/useMarqueeSelection";
import { useAssetsPaths } from "@assets/_paths";
import { describeError } from "@/lib/errors";
import { ColorSwatches } from "./ColorSwatches";
import { PRESET_COLORS } from "./tagColors";

const BATCH_ADD_LIMIT = 1000;
const EMPTY_TAGS: TagDTO[] = [];

function groupKey(name: string): string {
  const ch = name.trim().charAt(0);
  if (!ch) {
    return "#";
  }
  if (/[a-zA-Z]/.test(ch)) {
    return ch.toUpperCase();
  }
  return "#";
}

function parseBatchNames(raw: string): string[] {
  const parts = raw
    .split(/[\n,;，；]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const name of parts) {
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    unique.push(name);
  }
  return unique;
}

/**
 * 标签管理整页：单击标签在右侧面板编辑，双击跳到「全部素材」按该标签筛选；
 * Ctrl/Cmd/Shift 点击或框选可多选，批量操作同样在右侧面板；顶部「添加标签」走弹窗。
 */
export function TagsView() {
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const queryClient = useQueryClient();
  const tagsQuery = useTags();
  const tags = tagsQuery.data ?? EMPTY_TAGS;
  const target = useAssetsUiStore((state) => state.target);
  const setTarget = useAssetsUiStore((state) => state.setTarget);

  const [addOpen, setAddOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [batchText, setBatchText] = useState("");
  const [batchColor, setBatchColor] = useState(PRESET_COLORS[5]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** 框选刚结束时抑制随后的 click，避免误触发单击选中/编辑。 */
  const suppressClickUntil = useRef(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return tags;
    }
    return tags.filter((tag) => tag.name.toLowerCase().includes(q));
  }, [tags, query]);

  const filteredIds = useMemo(() => filtered.map((tag) => tag.id), [filtered]);

  const groups = useMemo(() => {
    const map = new Map<string, TagDTO[]>();
    for (const tag of filtered) {
      const key = groupKey(tag.name);
      const list = map.get(key);
      if (list) {
        list.push(tag);
      } else {
        map.set(key, [tag]);
      }
    }
    return [...map.entries()].sort(([a], [b]) => {
      if (a === "#") {
        return -1;
      }
      if (b === "#") {
        return 1;
      }
      return a.localeCompare(b);
    });
  }, [filtered]);

  const selectedIds = useMemo(
    () => (target.kind === "tags" ? target.ids : []),
    [target],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  // 搜索结果变化时同步给右侧「全选」，不改变已有选中集合。
  useEffect(() => {
    if (target.kind !== "tags") {
      return;
    }
    if (target.filteredIds?.join(",") !== filteredIds.join(",")) {
      setTarget({ ...target, filteredIds });
    }
  }, [filteredIds, setTarget, target]);

  /** 按下时即时测量所有 chip 相对内容层的矩形，避免滚动/缩放导致缓存过期。 */
  const measureRects = useCallback((): MarqueeItemRect[] => {
    const content = contentRef.current;
    if (!content) {
      return [];
    }
    const origin = content.getBoundingClientRect();
    return [...content.querySelectorAll<HTMLElement>("[data-tag-chip]")]
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          id: el.dataset.tagId ?? "",
          x: rect.left - origin.left,
          y: rect.top - origin.top,
          width: rect.width,
          height: rect.height,
        };
      })
      .filter((item) => Boolean(item.id));
  }, []);

  const { marquee, previewIds, onMouseDown } = useMarqueeSelection({
    enabled: filtered.length > 0,
    scrollRef,
    contentRef,
    measureRects,
    allowStartSelector: "[data-tag-chip]",
    baseSelection: selectedSet,
    onSelect: (ids, additive) => {
      suppressClickUntil.current = Date.now() + 80;
      const base = additive ? selectedIds : [];
      const next = [...new Set([...base, ...ids])];
      setTarget({ kind: "tags", ids: next, primary: null, filteredIds });
    },
    onTapEmpty: () => setTarget({ kind: "none" }),
  });

  const setSelection = (ids: string[], primary: string | null) => {
    setTarget({ kind: "tags", ids, primary, filteredIds });
  };

  const handleChipClick = (tag: TagDTO, event: React.MouseEvent) => {
    if (Date.now() < suppressClickUntil.current) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      const next = new Set(selectedIds);
      if (next.has(tag.id)) {
        next.delete(tag.id);
      } else {
        next.add(tag.id);
      }
      setSelection([...next], null);
      return;
    }
    // 普通单击：右侧面板展示该标签的可编辑详情。
    setSelection([tag.id], tag.id);
  };

  /** 双击标签：跳到「全部素材」并按标签名筛选。URL 的 `tag` 即事实源。 */
  const openInLibrary = (tag: TagDTO) => {
    const params = new URLSearchParams();
    params.append("tag", tag.name);
    navigate(`${paths.root}?${params.toString()}`);
  };

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.tags() });
    await queryClient.invalidateQueries({ queryKey: ["assets"] });
  };

  const batchNames = useMemo(() => parseBatchNames(batchText), [batchText]);
  const existingNames = useMemo(() => new Set(tags.map((tag) => tag.name)), [tags]);
  const batchPreviewCount = Math.min(batchNames.length, BATCH_ADD_LIMIT);

  const createMutation = useMutation({
    mutationFn: async () => {
      const names = batchNames.slice(0, BATCH_ADD_LIMIT);
      const known = new Set(existingNames);
      let created = 0;
      let skipped = 0;
      for (const name of names) {
        if (known.has(name)) {
          skipped += 1;
          continue;
        }
        try {
          await tagsApi.create({ name, color: batchColor });
          created += 1;
          known.add(name);
        } catch (cause) {
          if (cause instanceof ApiError && cause.code === "DUPLICATE_TAG") {
            skipped += 1;
            known.add(name);
            continue;
          }
          throw cause;
        }
      }
      return { created, skipped };
    },
    onSuccess: async (summary) => {
      await refresh();
      toast.add({
        title: translate("添加完成"),
        description: `${translate("新建 {{p0}} 个", { p0: summary.created })}${summary.skipped > 0 ? translate("，跳过 {{p0}} 个", { p0: summary.skipped }) : ""}`,
        type: "success",
      });
      setBatchText("");
      setAddOpen(false);
    },
    onError: (cause) => {
      toast.add({ title: translate("添加失败"), description: describeError(cause), type: "error" });
    },
  });

  const busy = createMutation.isPending;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-sm text-muted-foreground">{tags.length} {" "}{translate("个标签")}</span>
          <span className="hidden text-[11px] text-muted-foreground/70 xl:inline">
            {" "}{translate("Ctrl 点击或框选多选")}{" "}</span>
        </div>

        <label className="relative mx-auto flex h-8 w-full max-w-sm items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={translate("检索标签...")}
            aria-label={translate("检索标签")}
            className="h-8 w-full rounded-full border border-input bg-transparent pl-8 pr-3 text-xs outline-none focus-visible:border-ring"
          />
        </label>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              setAddOpen(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            {" "}{translate("添加标签")}{" "}</Button>
        </div>
      </header>

      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4"
        onMouseDown={onMouseDown}
      >
        {tagsQuery.isLoading && (
          <p className="text-xs text-muted-foreground">{translate("加载标签…")}</p>
        )}
        {!tagsQuery.isLoading && filtered.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {tags.length === 0 ? translate("还没有标签。点右上角添加。") : translate("没有匹配的标签。")}
          </p>
        )}

        <div ref={contentRef} className="relative">
          <div className="space-y-5">
            {groups.map(([key, items]) => (
              <section key={key}>
                <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{key}</h2>
                <div className="flex flex-wrap gap-2">
                  {items.map((tag) => {
                    const active = selectedSet.has(tag.id) || previewIds.has(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        data-tag-chip
                        data-tag-id={tag.id}
                        aria-pressed={active}
                        onClick={(event) => handleChipClick(tag, event)}
                        onDoubleClick={() => openInLibrary(tag)}
                        title={translate("单击在右侧编辑；双击查看该标签下的全部素材；Ctrl 点击或框选多选")}
                        className={
                          "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors " +
                          (active
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-background hover:bg-muted/50")
                        }
                      >
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: tag.color }}
                          aria-hidden
                        />
                        <span className="max-w-[12rem] truncate">{tag.name}</span>
                        <span className={active ? "opacity-70" : "text-muted-foreground"}>
                          {tag.asset_count ?? 0}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>

          {marquee && (
            <div
              data-marquee="true"
              className="pointer-events-none absolute z-20 border border-primary/70 bg-primary/10"
              style={{
                left: marquee.x,
                top: marquee.y,
                width: marquee.width,
                height: marquee.height,
              }}
            />
          )}
        </div>
      </div>

      {/* 添加标签弹窗 */}
      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          if (!open) {
            setBatchText("");
          }
          setAddOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{translate("添加标签")}</DialogTitle>
            <DialogDescription>
              {" "}{translate("每行一个标签，也可用逗号或分号分隔。重复和已有标签会自动跳过，每次最多")}{" "}{BATCH_ADD_LIMIT} {" "}{translate("个。")}{" "}</DialogDescription>
          </DialogHeader>
          <textarea
            value={batchText}
            onChange={(event) => setBatchText(event.target.value)}
            placeholder={translate("风景\n人物\n旅行")}
            aria-label={translate("标签名称列表")}
            className="min-h-40 w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring"
          />
          <div className="flex flex-col gap-2">
            <ColorSwatches value={batchColor} onChange={setBatchColor} label={translate("标签颜色")} />
            <p className="text-xs text-muted-foreground">
              {batchPreviewCount} {" "}{translate("个标签（最多")}{" "}{BATCH_ADD_LIMIT} {" "}{translate("个）")}{" "}{batchNames.length > BATCH_ADD_LIMIT ? translate("，超出部分将忽略") : ""}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setAddOpen(false)}>
              {" "}{translate("取消")}{" "}</Button>
            <Button disabled={busy || batchPreviewCount === 0} onClick={() => createMutation.mutate()}>
              {createMutation.isPending ? translate("添加中…") : translate("确认添加")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
