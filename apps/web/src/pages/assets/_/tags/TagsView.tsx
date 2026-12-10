import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Check,
  ListTodo,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { ApiError } from "@/api/client";
import { tagsApi } from "@/api/assets";
import type { TagDTO } from "@/api/types";
import { queryKeys, useTags } from "@/pages/assets/_/hooks";
import { describeError } from "@/lib/errors";

const DEFAULT_COLOR = "#64748b";
const PRESET_COLORS = [
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#06b6d4",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#64748b",
];
const BATCH_ADD_LIMIT = 1000;

type ViewMode = "list" | "batch-add";
type PanelMode = null | "move" | "delete";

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

function ColorSwatches({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      {PRESET_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={`颜色 ${color}`}
          aria-pressed={value.toLowerCase() === color.toLowerCase()}
          onClick={() => onChange(color)}
          className={
            "size-6 rounded-full border-2 transition-transform " +
            (value.toLowerCase() === color.toLowerCase()
              ? "scale-110 border-foreground"
              : "border-transparent hover:scale-105")
          }
          style={{ backgroundColor: color }}
        />
      ))}
      <input
        type="color"
        value={value}
        aria-label={`${label}自定义`}
        onChange={(event) => onChange(event.target.value)}
        className="size-6 shrink-0 cursor-pointer rounded border border-input bg-transparent p-0"
      />
    </div>
  );
}

/**
 * 标签管理整页：列表 / 批量添加 / 选择后关联移动与删除。
 * 不用弹窗；操作都在本页内联完成。
 */
export function TagsView() {
  const queryClient = useQueryClient();
  const tagsQuery = useTags();
  const tags = tagsQuery.data ?? [];

  const [view, setView] = useState<ViewMode>("list");
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [panel, setPanel] = useState<PanelMode>(null);
  const [targetId, setTargetId] = useState("");
  const [deleteMode, setDeleteMode] = useState<"tag" | "assoc">("tag");

  const [batchText, setBatchText] = useState("");
  const [batchColor, setBatchColor] = useState(PRESET_COLORS[5]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftColor, setDraftColor] = useState(DEFAULT_COLOR);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.tags() });
    await queryClient.invalidateQueries({ queryKey: ["assets"] });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return tags;
    }
    return tags.filter((tag) => tag.name.toLowerCase().includes(q));
  }, [tags, query]);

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

  const batchNames = useMemo(() => parseBatchNames(batchText), [batchText]);
  const existingNames = useMemo(() => new Set(tags.map((tag) => tag.name)), [tags]);
  const batchPreviewCount = Math.min(batchNames.length, BATCH_ADD_LIMIT);

  const exitSelect = () => {
    setSelecting(false);
    setSelected(new Set());
    setPanel(null);
    setTargetId("");
    setDeleteMode("tag");
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelected(new Set(filtered.map((tag) => tag.id)));
  };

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
        title: "批量添加完成",
        description: `新建 ${summary.created} 个${summary.skipped > 0 ? `，跳过 ${summary.skipped} 个` : ""}`,
        type: "success",
      });
      setBatchText("");
      setView("list");
    },
    onError: (cause) => {
      toast.add({ title: "批量添加失败", description: describeError(cause), type: "error" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: (payload: { id: string; name: string; color: string }) =>
      tagsApi.update(payload.id, { name: payload.name, color: payload.color }),
    onSuccess: async () => {
      setEditingId(null);
      await refresh();
    },
    onError: (cause) => {
      toast.add({ title: "更新失败", description: describeError(cause), type: "error" });
    },
  });

  const mergeMutation = useMutation({
    mutationFn: () =>
      tagsApi.merge({
        source_ids: [...selected],
        target_id: targetId,
      }),
    onSuccess: async (response) => {
      await refresh();
      toast.add({
        title: "关联已移动",
        description: `迁移 ${response.moved} 条关联，删除 ${response.deleted_sources} 个标签`,
        type: "success",
      });
      exitSelect();
    },
    onError: (cause) => {
      toast.add({ title: "移动失败", description: describeError(cause), type: "error" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const ids = [...selected];
      if (deleteMode === "assoc") {
        let cleared = 0;
        for (const id of ids) {
          const response = await tagsApi.clearAssociations(id);
          cleared += response.cleared;
        }
        return { kind: "assoc" as const, cleared, removed: 0 };
      }
      for (const id of ids) {
        await tagsApi.remove(id);
      }
      return { kind: "tag" as const, cleared: 0, removed: ids.length };
    },
    onSuccess: async (summary) => {
      await refresh();
      toast.add({
        title: summary.kind === "tag" ? "标签已删除" : "关联已清除",
        description:
          summary.kind === "tag"
            ? `删除 ${summary.removed} 个标签（素材保留）`
            : `解除 ${summary.cleared} 条关联`,
        type: "success",
      });
      exitSelect();
    },
    onError: (cause) => {
      toast.add({ title: "删除失败", description: describeError(cause), type: "error" });
    },
  });

  const busy =
    createMutation.isPending ||
    updateMutation.isPending ||
    mergeMutation.isPending ||
    deleteMutation.isPending;

  const moveTargets = tags.filter((tag) => !selected.has(tag.id));

  if (view === "batch-add") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
          <h1 className="text-sm font-medium">批量添加</h1>
          <p className="text-xs text-muted-foreground">
            每行一个标签，也可用逗号或分号分隔。重复和已有标签会自动跳过，每次最多 {BATCH_ADD_LIMIT}{" "}
            个。
          </p>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <textarea
            value={batchText}
            onChange={(event) => setBatchText(event.target.value)}
            placeholder={"风景\n人物\n旅行"}
            className="min-h-48 flex-1 resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ColorSwatches
              value={batchColor}
              onChange={setBatchColor}
              label="批量标签颜色"
            />
            <p className="text-xs text-muted-foreground">
              {batchPreviewCount} 个标签（最多 {BATCH_ADD_LIMIT} 个）
              {batchNames.length > BATCH_ADD_LIMIT ? "，超出部分将忽略" : ""}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setBatchText("");
                setView("list");
              }}
            >
              取消
            </Button>
            <Button
              disabled={busy || batchPreviewCount === 0}
              onClick={() => createMutation.mutate()}
            >
              {createMutation.isPending ? "添加中…" : "确认"}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="shrink-0 text-sm text-muted-foreground">{tags.length} 个标签</span>

        <label className="relative mx-auto flex h-8 w-full max-w-sm items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="检索标签..."
            aria-label="检索标签"
            className="h-8 w-full rounded-full border border-input bg-transparent pl-8 pr-3 text-xs outline-none focus-visible:border-ring"
          />
        </label>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            variant={selecting ? "secondary" : "outline"}
            size="sm"
            disabled={busy || tags.length === 0}
            onClick={() => {
              if (selecting) {
                exitSelect();
              } else {
                setSelecting(true);
                setPanel(null);
              }
            }}
          >
            <ListTodo className="size-3.5" aria-hidden />
            批量操作
          </Button>
          <Button
            size="sm"
            disabled={busy || selecting}
            onClick={() => {
              exitSelect();
              setView("batch-add");
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            批量添加
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {tagsQuery.isLoading && (
          <p className="text-xs text-muted-foreground">加载标签…</p>
        )}
        {!tagsQuery.isLoading && filtered.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {tags.length === 0 ? "还没有标签。点右上角批量添加。" : "没有匹配的标签。"}
          </p>
        )}

        <div className="space-y-5">
          {groups.map(([key, items]) => (
            <section key={key}>
              <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{key}</h2>
              <div className="flex flex-wrap gap-2">
                {items.map((tag) => {
                  const active = selected.has(tag.id);
                  const editing = editingId === tag.id;

                  if (editing && !selecting) {
                    return (
                      <div
                        key={tag.id}
                        className="flex min-w-[220px] flex-col gap-2 rounded-lg border border-border bg-muted/30 p-2"
                      >
                        <input
                          autoFocus
                          value={draftName}
                          aria-label="标签名称"
                          onChange={(event) => setDraftName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && draftName.trim()) {
                              updateMutation.mutate({
                                id: tag.id,
                                name: draftName.trim(),
                                color: draftColor,
                              });
                            }
                            if (event.key === "Escape") {
                              setEditingId(null);
                            }
                          }}
                          className="h-8 border border-input bg-transparent px-2 text-xs outline-none"
                        />
                        <ColorSwatches
                          value={draftColor}
                          onChange={setDraftColor}
                          label={`编辑 ${tag.name} 颜色`}
                        />
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            aria-label="取消编辑"
                            onClick={() => setEditingId(null)}
                            className="flex size-7 items-center justify-center text-muted-foreground hover:text-foreground"
                          >
                            <X className="size-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            aria-label="保存标签"
                            disabled={!draftName.trim() || busy}
                            onClick={() =>
                              updateMutation.mutate({
                                id: tag.id,
                                name: draftName.trim(),
                                color: draftColor,
                              })
                            }
                            className="flex size-7 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40"
                          >
                            <Check className="size-3.5" aria-hidden />
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={selecting ? active : undefined}
                      onClick={() => {
                        if (selecting) {
                          toggleSelect(tag.id);
                          return;
                        }
                        setEditingId(tag.id);
                        setDraftName(tag.name);
                        setDraftColor(tag.color || DEFAULT_COLOR);
                      }}
                      className={
                        "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors " +
                        (selecting && active
                          ? "border-foreground bg-foreground text-background"
                          : "border-border bg-background hover:bg-muted/50")
                      }
                    >
                      {selecting && (
                        <span
                          className={
                            "flex size-3.5 items-center justify-center rounded-sm border " +
                            (active
                              ? "border-background bg-background text-foreground"
                              : "border-muted-foreground/50")
                          }
                          aria-hidden
                        >
                          {active && <Check className="size-2.5" />}
                        </span>
                      )}
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tag.color }}
                        aria-hidden
                      />
                      <span className="max-w-[12rem] truncate">{tag.name}</span>
                      <span className={selecting && active ? "opacity-70" : "text-muted-foreground"}>
                        {tag.asset_count ?? 0}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </div>

      {selecting && selected.size > 0 && (
        <footer className="pointer-events-auto absolute bottom-5 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col gap-2 rounded-2xl border border-border bg-popover/95 px-3.5 py-2.5 text-xs shadow-float backdrop-blur-md">
          {panel === "move" && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
              <span className="text-muted-foreground">将关联迁到</span>
              <select
                aria-label="目标标签"
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                className="h-8 min-w-[10rem] rounded-md border border-input bg-background px-2 outline-none"
              >
                <option value="">选择目标标签…</option>
                {moveTargets.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                disabled={busy || !targetId || moveTargets.length === 0}
                onClick={() => mergeMutation.mutate()}
              >
                确认移动
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel(null)}>
                取消
              </Button>
              {moveTargets.length === 0 && (
                <span className="text-muted-foreground">需要至少一个未选中的目标标签</span>
              )}
            </div>
          )}

          {panel === "delete" && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="tag-delete-mode"
                  checked={deleteMode === "tag"}
                  onChange={() => setDeleteMode("tag")}
                />
                删除标签（顺带解除关联）
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="tag-delete-mode"
                  checked={deleteMode === "assoc"}
                  onChange={() => setDeleteMode("assoc")}
                />
                仅清除关联（保留标签）
              </label>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => deleteMutation.mutate()}
              >
                确认
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel(null)}>
                取消
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 font-medium">已选 {selected.size} 项</span>
            <Button variant="ghost" size="sm" disabled={busy} onClick={selectAllFiltered}>
              全选
            </Button>
            <div className="ml-auto flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setPanel("move");
                  setTargetId("");
                }}
              >
                <ArrowLeftRight className="size-3.5" aria-hidden />
                移动关联
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                disabled={busy}
                onClick={() => setPanel("delete")}
              >
                <Trash2 className="size-3.5" aria-hidden />
                删除
              </Button>
              <Button variant="ghost" size="sm" aria-label="关闭选择" disabled={busy} onClick={exitSelect}>
                <X className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        </footer>
      )}
    </div>
  );
}
