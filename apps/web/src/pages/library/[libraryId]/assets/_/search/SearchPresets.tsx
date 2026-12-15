import { translate } from "@/i18n";
import { useMemo, useState } from "react";
import { Bookmark, Pencil, Plus, Settings2, Trash2, X } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@hdm/ui/components/popover";
import { Button } from "@hdm/ui/components/button";
import { Input } from "@hdm/ui/components/input";
import { toast } from "@hdm/ui/components/toast";
import type { SortField, SortOrder } from "@/api/types";
import type { LibraryFilter } from "./filters";
import {
  isPresetWorthy,
  useSearchPresetStore,
  type SearchPreset,
} from "./searchPresetStore";

/** 稳定空列表：`?? []` 每次新建引用会让 useSyncExternalStore 死循环。 */
const EMPTY_PRESETS: SearchPreset[] = [];

interface SearchPresetsProps {
  libraryId: string;
  filter: LibraryFilter;
  sort: SortField;
  order: SortOrder;
  onApply: (preset: SearchPreset) => void;
}

/**
 * 搜索合条右侧书签：快捷组合搜索预设。
 * 空态 / 保存当前 / 管理（重命名、删除），对齐参考图 2。
 */
export function SearchPresets({
  libraryId,
  filter,
  sort,
  order,
  onApply,
}: SearchPresetsProps) {
  const presets = useSearchPresetStore(
    (state) => state.byLibrary[libraryId] ?? EMPTY_PRESETS,
  );
  const save = useSearchPresetStore((state) => state.save);
  const rename = useSearchPresetStore((state) => state.rename);
  const remove = useSearchPresetStore((state) => state.remove);

  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [naming, setNaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

  const canSave = useMemo(() => isPresetWorthy(filter), [filter]);

  const resetTransient = () => {
    setManaging(false);
    setNaming(false);
    setDraftName("");
    setEditingId(null);
    setEditName("");
  };

  const beginSave = () => {
    if (!canSave) {
      toast.add({
        title: translate("当前没有可保存的搜索条件"),
        description: translate("先输入关键词或设置筛选，再保存为预设。"),
        type: "info",
      });
      return;
    }
    const hint =
      filter.query.trim() ||
      (filter.tags.length > 0 ? filter.tags.join(" · ") : "") ||
      (filter.searchMode === "subtitle" ? translate("字幕搜索") : translate("组合搜索"));
    setDraftName(hint.slice(0, 32));
    setNaming(true);
    setManaging(false);
  };

  const confirmSave = () => {
    const preset = save(libraryId, {
      name: draftName.trim() || translate("未命名预设"),
      filter,
      sort,
      order,
    });
    if (!preset) {
      toast.add({ title: translate("保存失败"), type: "error" });
      return;
    }
    toast.add({ title: translate("已保存搜索预设"), description: preset.name, type: "success" });
    setNaming(false);
    setDraftName("");
  };

  const startRename = (preset: SearchPreset) => {
    setEditingId(preset.id);
    setEditName(preset.name);
  };

  const confirmRename = (id: string) => {
    rename(libraryId, id, editName);
    setEditingId(null);
    setEditName("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) resetTransient();
      }}
    >
      <PopoverTrigger
        aria-label={translate("搜索预设")}
        title={translate("搜索预设")}
        className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Bookmark className="size-3.5" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-0 p-0">
        <PopoverHeader className="flex flex-row items-center justify-between gap-2 border-b border-border px-3 py-2.5">
          <PopoverTitle className="text-[13px]">
            {managing ? translate("管理搜索预设") : naming ? translate("保存当前搜索") : translate("搜索预设")}
          </PopoverTitle>
          <button
            type="button"
            aria-label={translate("关闭")}
            onClick={() => setOpen(false)}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </PopoverHeader>

        {naming ? (
          <div className="flex flex-col gap-2 p-3">
            <Input
              autoFocus
              value={draftName}
              placeholder={translate("预设名称")}
              aria-label={translate("预设名称")}
              onChange={(event) => setDraftName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  confirmSave();
                }
              }}
              className="h-8"
            />
            <div className="flex justify-end gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => setNaming(false)}>
                {" "}{translate("取消")}{" "}</Button>
              <Button size="sm" onClick={confirmSave}>
                {" "}{translate("保存")}{" "}</Button>
            </div>
          </div>
        ) : managing ? (
          <div className="flex max-h-64 flex-col">
            {presets.length === 0 ? (
              <p className="px-3 py-8 text-center text-[12px] text-muted-foreground">{translate("暂无预设")}</p>
            ) : (
              <ul className="overflow-y-auto py-1">
                {presets.map((preset) => (
                  <li
                    key={preset.id}
                    className="flex items-center gap-1 px-2 py-1.5 hover:bg-muted/60"
                  >
                    {editingId === preset.id ? (
                      <Input
                        autoFocus
                        value={editName}
                        aria-label={translate("重命名预设")}
                        onChange={(event) => setEditName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            confirmRename(preset.id);
                          }
                          if (event.key === "Escape") {
                            setEditingId(null);
                          }
                        }}
                        onBlur={() => confirmRename(preset.id)}
                        className="h-7 flex-1"
                      />
                    ) : (
                      <span className="min-w-0 flex-1 truncate px-1 text-[12px]">{preset.name}</span>
                    )}
                    <button
                      type="button"
                      aria-label={translate("重命名 {{p0}}", { p0: preset.name })}
                      title={translate("重命名")}
                      onClick={() => startRename(preset)}
                      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Pencil className="size-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={translate("删除 {{p0}}", { p0: preset.name })}
                      title={translate("删除")}
                      onClick={() => remove(libraryId, preset.id)}
                      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t border-border p-2">
              <Button variant="ghost" size="sm" className="w-full" onClick={() => setManaging(false)}>
                {" "}{translate("返回")}{" "}</Button>
            </div>
          </div>
        ) : (
          <>
            <div className="max-h-56 overflow-y-auto">
              {presets.length === 0 ? (
                <p className="px-3 py-8 text-center text-[12px] text-muted-foreground">{translate("暂无预设")}</p>
              ) : (
                <ul className="py-1">
                  {presets.map((preset) => (
                    <li key={preset.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onApply(preset);
                          setOpen(false);
                        }}
                        className="flex w-full items-center px-3 py-2 text-left text-[12px] transition-colors hover:bg-muted/70"
                      >
                        <span className="truncate">{preset.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex flex-col border-t border-border">
              <button
                type="button"
                onClick={beginSave}
                className="flex items-center gap-2 px-3 py-2.5 text-left text-[12px] transition-colors hover:bg-muted/70"
              >
                <Plus className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {" "}{translate("保存当前搜索")}{" "}</button>
              <button
                type="button"
                onClick={() => setManaging(true)}
                className="flex items-center gap-2 px-3 py-2.5 text-left text-[12px] transition-colors hover:bg-muted/70"
              >
                <Settings2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {" "}{translate("管理搜索预设")}{" "}</button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
