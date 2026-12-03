import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { tagsApi } from "@/api/assets";
import type { TagDTO } from "@/api/types";
import { queryKeys, useTags } from "@/features/assets/hooks";
import { describeError } from "@/lib/errors";

const DEFAULT_COLOR = "#64748b";
const PRESET_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"];

interface TagManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 标签 CRUD：新建、改名、改色、删除。打标本身在详情抽屉与批量操作里做。 */
export function TagManager({ open, onOpenChange }: TagManagerProps) {
  const queryClient = useQueryClient();
  const tags = useTags();

  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(PRESET_COLORS[5]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftColor, setDraftColor] = useState(DEFAULT_COLOR);
  const [pendingDelete, setPendingDelete] = useState<TagDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.tags() });
    // 标签名会出现在素材卡片/详情里，改名后列表也得跟着更新。
    void queryClient.invalidateQueries({ queryKey: ["assets"] });
  };

  const createMutation = useMutation({
    mutationFn: (payload: { name: string; color: string }) => tagsApi.create(payload),
    onSuccess: () => {
      setNewName("");
      setError(null);
      refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const updateMutation = useMutation({
    mutationFn: (payload: { id: string; name: string; color: string }) =>
      tagsApi.update(payload.id, { name: payload.name, color: payload.color }),
    onSuccess: () => {
      setEditingId(null);
      setError(null);
      refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => tagsApi.remove(id),
    onSuccess: () => {
      setPendingDelete(null);
      setError(null);
      refresh();
    },
    onError: (cause) => {
      setPendingDelete(null);
      setError(describeError(cause));
    },
  });

  const items = tags.data ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>标签管理</DialogTitle>
          <DialogDescription>改名会同步影响已打标的素材；删标签只解除关联，不删素材。</DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-1.5">
          <input
            value={newName}
            placeholder="新标签名"
            aria-label="新标签名"
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && newName.trim() && !createMutation.isPending) {
                createMutation.mutate({ name: newName.trim(), color: newColor });
              }
            }}
            className="h-8 min-w-0 flex-1 border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          <input
            type="color"
            value={newColor}
            aria-label="新标签颜色"
            onChange={(event) => setNewColor(event.target.value)}
            className="size-8 shrink-0 cursor-pointer border border-input bg-transparent p-0.5"
          />
          <button
            type="button"
            disabled={!newName.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate({ name: newName.trim(), color: newColor })}
            className="flex h-8 shrink-0 items-center gap-1 border border-primary bg-primary px-2 text-xs text-primary-foreground disabled:opacity-50"
          >
            <Plus className="size-3.5" aria-hidden />
            新建
          </button>
        </div>

        {error && <p className="text-[11px] text-destructive">{error}</p>}

        <div className="max-h-80 min-h-24 overflow-y-auto border border-border">
          {items.length === 0 && (
            <p className="p-3 text-xs text-muted-foreground">还没有标签。先在上面新建一个。</p>
          )}
          {items.map((tag) =>
            editingId === tag.id ? (
              <div key={tag.id} className="flex items-center gap-1 border-b border-border px-2 py-1.5 last:border-b-0">
                <input
                  autoFocus
                  value={draftName}
                  aria-label="标签新名称"
                  onChange={(event) => setDraftName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      updateMutation.mutate({ id: tag.id, name: draftName.trim(), color: draftColor });
                    }
                    if (event.key === "Escape") {
                      setEditingId(null);
                    }
                  }}
                  className="h-7 min-w-0 flex-1 border border-input bg-transparent px-2 text-xs outline-none"
                />
                <input
                  type="color"
                  value={draftColor}
                  aria-label="标签新颜色"
                  onChange={(event) => setDraftColor(event.target.value)}
                  className="size-7 shrink-0 cursor-pointer border border-input bg-transparent p-0.5"
                />
                <button
                  type="button"
                  aria-label="保存标签"
                  disabled={!draftName.trim() || updateMutation.isPending}
                  onClick={() =>
                    updateMutation.mutate({ id: tag.id, name: draftName.trim(), color: draftColor })
                  }
                  className="flex size-7 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  <Check className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="取消编辑"
                  onClick={() => setEditingId(null)}
                  className="flex size-7 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
            ) : (
              <div key={tag.id} className="group flex items-center gap-2 border-b border-border px-2 py-1.5 last:border-b-0">
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: tag.color }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate text-xs">{tag.name}</span>
                <button
                  type="button"
                  aria-label={`编辑标签 ${tag.name}`}
                  onClick={() => {
                    setEditingId(tag.id);
                    setDraftName(tag.name);
                    setDraftColor(tag.color);
                    setError(null);
                  }}
                  className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
                >
                  <Pencil className="size-3" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={`删除标签 ${tag.name}`}
                  onClick={() => setPendingDelete(tag)}
                  className="flex size-6 items-center justify-center text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                >
                  <Trash2 className="size-3" aria-hidden />
                </button>
              </div>
            ),
          )}
        </div>

        <AlertDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(next) => {
            if (!next) {
              setPendingDelete(null);
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除标签「{pendingDelete?.name}」？</AlertDialogTitle>
              <AlertDialogDescription>
                会解除它与所有素材的关联，素材本身不受影响。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={deleteMutation.isPending}
                onClick={() => {
                  if (pendingDelete) {
                    deleteMutation.mutate(pendingDelete.id);
                  }
                }}
              >
                删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
