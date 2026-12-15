import { translate } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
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
import { useAssetsPaths } from "@assets/_paths";
import { describeError } from "@/lib/errors";
import { useKeepAliveActive } from "@/router/keepAlive";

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
/** 单击与双击的判别窗口：窗口内来第二次点击即视为双击，取消浮层改为跳转。 */
const DOUBLE_CLICK_MS = 260;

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
          aria-label={translate("颜色 {{p0}}", { p0: color })}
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
        aria-label={translate("{{p0}}自定义", { p0: label })}
        onChange={(event) => onChange(event.target.value)}
        className="size-6 shrink-0 cursor-pointer rounded border border-input bg-transparent p-0"
      />
    </div>
  );
}

/**
 * 标签管理整页：单击标签弹浮层改名/换色，双击跳到「全部素材」按该标签筛选，
 * 顶部「添加标签」走弹窗，批量选中后可移动关联与删除。
 */
export function TagsView() {
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const queryClient = useQueryClient();
  // 后台页不抢 Esc / 点击外部：浮层监听只在当前前台页生效。
  const keepAliveActive = useKeepAliveActive();
  const tagsQuery = useTags();
  const tags = tagsQuery.data ?? [];
  const setTarget = useAssetsUiStore((state) => state.setTarget);
  const setInspectorOpen = useAssetsUiStore((state) => state.setInspectorOpen);

  const [addOpen, setAddOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [panel, setPanel] = useState<PanelMode>(null);
  const [targetId, setTargetId] = useState("");
  const [deleteMode, setDeleteMode] = useState<"tag" | "assoc">("tag");

  const [batchText, setBatchText] = useState("");
  const [batchColor, setBatchColor] = useState(PRESET_COLORS[5]);

  // 编辑浮层：锚定在被单击的标签 chip 下方。
  const [editingTag, setEditingTag] = useState<TagDTO | null>(null);
  const [anchorPos, setAnchorPos] = useState<{ top: number; left: number } | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftColor, setDraftColor] = useState(DEFAULT_COLOR);
  const clickTimer = useRef<number | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(
    () => () => {
      if (clickTimer.current !== null) {
        window.clearTimeout(clickTimer.current);
      }
    },
    [],
  );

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

  /** 双击标签：跳到「全部素材」并按标签名筛选。URL 的 `tag` 即事实源。 */
  const openInLibrary = (tag: TagDTO) => {
    const params = new URLSearchParams();
    params.append("tag", tag.name);
    navigate(`${paths.root}?${params.toString()}`);
  };

  const closeEditor = () => {
    setEditingTag(null);
    setAnchorPos(null);
  };

  /** 以 chip 为锚点打开编辑浮层：定位在 chip 下方，右边缘超出时左移。 */
  const openEditor = (tag: TagDTO, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const width = 288;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setAnchorPos({ top: rect.bottom + 6, left });
    setEditingTag(tag);
    setDraftName(tag.name);
    setDraftColor(tag.color || DEFAULT_COLOR);
  };

  /** 单击标签（延迟判别双击）：既开浮层；对已打开的同一标签则收起。 */
  const scheduleEdit = (tag: TagDTO, el: HTMLElement) => {
    if (editingTag?.id === tag.id) {
      closeEditor();
      return;
    }
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
    }
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      openEditor(tag, el);
    }, DOUBLE_CLICK_MS);
  };

  const handleChipClick = (tag: TagDTO, el: HTMLElement) => {
    if (selecting) {
      // 批量模式下单击只切换勾选，不弹浮层也不跳转。
      toggleSelect(tag.id);
      return;
    }
    // 单击选中标签：Inspector 显示标签详情（与改名浮层并存）。
    setTarget({ kind: "tag", tagId: tag.id });
    setInspectorOpen(true);
    scheduleEdit(tag, el);
  };

  const handleChipDoubleClick = (tag: TagDTO) => {
    if (selecting) {
      return;
    }
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    closeEditor();
    openInLibrary(tag);
  };

  /**
   * 浮层打开时：点外部 / Esc / 滚动 / 缩放即收起。
   * 点击锚定的 chip 本身交给它的 onClick 做 toggle，不在这里重复处理。
   */
  useEffect(() => {
    if (!editingTag || !keepAliveActive) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) {
        return;
      }
      if (target && (event.target as HTMLElement).closest("[data-tag-chip]")) {
        return;
      }
      closeEditor();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeEditor();
      }
    };
    const onScrollResize = () => closeEditor();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScrollResize, true);
    window.addEventListener("resize", onScrollResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScrollResize, true);
      window.removeEventListener("resize", onScrollResize);
    };
  }, [editingTag, keepAliveActive]);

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

  const updateMutation = useMutation({
    mutationFn: (payload: { id: string; name: string; color: string }) =>
      tagsApi.update(payload.id, { name: payload.name, color: payload.color }),
    onSuccess: async () => {
      setEditingTag(null);
      await refresh();
    },
    onError: (cause) => {
      toast.add({ title: translate("更新失败"), description: describeError(cause), type: "error" });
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
        title: translate("关联已移动"),
        description: translate("迁移 {{p0}} 条关联，删除 {{p1}} 个标签", { p0: response.moved, p1: response.deleted_sources }),
        type: "success",
      });
      exitSelect();
    },
    onError: (cause) => {
      toast.add({ title: translate("移动失败"), description: describeError(cause), type: "error" });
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
        title: summary.kind === "tag" ? translate("标签已删除") : translate("关联已清除"),
        description:
          summary.kind === "tag"
            ? translate("删除 {{p0}} 个标签（素材保留）", { p0: summary.removed })
            : translate("解除 {{p0}} 条关联", { p0: summary.cleared }),
        type: "success",
      });
      exitSelect();
    },
    onError: (cause) => {
      toast.add({ title: translate("删除失败"), description: describeError(cause), type: "error" });
    },
  });

  const busy =
    createMutation.isPending ||
    updateMutation.isPending ||
    mergeMutation.isPending ||
    deleteMutation.isPending;

  const moveTargets = tags.filter((tag) => !selected.has(tag.id));

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="shrink-0 text-sm text-muted-foreground">{tags.length} {" "}{translate("个标签")}</span>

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
            variant={selecting ? "secondary" : "outline"}
            size="sm"
            disabled={busy || tags.length === 0}
            onClick={() => {
              if (selecting) {
                exitSelect();
              } else {
                setEditingTag(null);
                setSelecting(true);
                setPanel(null);
              }
            }}
          >
            <ListTodo className="size-3.5" aria-hidden />
            {" "}{translate("批量操作")}{" "}</Button>
          <Button
            size="sm"
            disabled={busy || selecting}
            onClick={() => {
              setEditingTag(null);
              setAddOpen(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            {" "}{translate("添加标签")}{" "}</Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {tagsQuery.isLoading && (
          <p className="text-xs text-muted-foreground">{translate("加载标签…")}</p>
        )}
        {!tagsQuery.isLoading && filtered.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {tags.length === 0 ? translate("还没有标签。点右上角添加。") : translate("没有匹配的标签。")}
          </p>
        )}

        <div className="space-y-5">
          {groups.map(([key, items]) => (
            <section key={key}>
              <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{key}</h2>
              <div className="flex flex-wrap gap-2">
                {items.map((tag) => {
                  const active = selected.has(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      data-tag-chip
                      aria-pressed={selecting ? active : undefined}
                      onClick={(event) => handleChipClick(tag, event.currentTarget)}
                      onDoubleClick={() => handleChipDoubleClick(tag)}
                      title={translate("单击修改；双击查看该标签下的全部素材")}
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
              <span className="text-muted-foreground">{translate("将关联迁到")}</span>
              <select
                aria-label={translate("目标标签")}
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                className="h-8 min-w-[10rem] rounded-md border border-input bg-background px-2 outline-none"
              >
                <option value="">{translate("选择目标标签…")}</option>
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
                {" "}{translate("确认移动")}{" "}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel(null)}>
                {" "}{translate("取消")}{" "}</Button>
              {moveTargets.length === 0 && (
                <span className="text-muted-foreground">{translate("需要至少一个未选中的目标标签")}</span>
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
                {" "}{translate("删除标签（顺带解除关联）")}{" "}</label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="tag-delete-mode"
                  checked={deleteMode === "assoc"}
                  onChange={() => setDeleteMode("assoc")}
                />
                {" "}{translate("仅清除关联（保留标签）")}{" "}</label>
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
          )}

          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 font-medium">{translate("已选 {{p0}} 项", { p0: selected.size })}</span>
            <Button variant="ghost" size="sm" disabled={busy} onClick={selectAllFiltered}>
              {" "}{translate("全选")}{" "}</Button>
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
                {" "}{translate("移动关联")}{" "}</Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                disabled={busy}
                onClick={() => setPanel("delete")}
              >
                <Trash2 className="size-3.5" aria-hidden />
                {" "}{translate("删除")}{" "}</Button>
              <Button variant="ghost" size="sm" aria-label={translate("关闭选择")} disabled={busy} onClick={exitSelect}>
                <X className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        </footer>
      )}

      {/* 单击标签弹出的修改浮层（固定定位，锚在 chip 下方） */}
      {editingTag &&
        anchorPos &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={translate("修改标签")}
            style={{ top: anchorPos.top, left: anchorPos.left }}
            className="fixed z-50 flex w-72 flex-col gap-2.5 rounded-none bg-popover p-2.5 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
          >
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">{translate("修改标签")}</span>
              <span className="text-[11px] text-muted-foreground">
                {" "}{translate("修改名称或颜色，双击标签可跳转筛选。")}{" "}</span>
            </div>
            <input
              autoFocus
              value={draftName}
              aria-label={translate("标签名称")}
              onChange={(event) => setDraftName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && draftName.trim()) {
                  updateMutation.mutate({
                    id: editingTag.id,
                    name: draftName.trim(),
                    color: draftColor,
                  });
                }
                if (event.key === "Escape") {
                  closeEditor();
                }
              }}
              className="h-8 w-full border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
            />
            <ColorSwatches
              value={draftColor}
              onChange={setDraftColor}
              label={translate("编辑 {{p0}} 颜色", { p0: editingTag.name })}
            />
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const tag = editingTag;
                  closeEditor();
                  openInLibrary(tag);
                }}
                className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
              >
                {" "}{translate("查看素材")}{" "}</button>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" onClick={closeEditor}>
                  {" "}{translate("取消")}{" "}</Button>
                <Button
                  size="sm"
                  disabled={!draftName.trim() || busy}
                  onClick={() =>
                    updateMutation.mutate({
                      id: editingTag.id,
                      name: draftName.trim(),
                      color: draftColor,
                    })
                  }
                >
                  {updateMutation.isPending ? translate("保存中…") : translate("保存")}
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}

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
