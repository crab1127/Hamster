import { translate } from "@/i18n";
import { MousePointerClick } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import type { TagDTO } from "@/api/types";
import { TagBatchActions } from "./TagBatchActions";

interface TagBatchPanelProps {
  selectedIds: string[];
  tags: TagDTO[];
  /** 当前筛选结果，供「全选」使用。 */
  filteredIds: string[];
  onSelect: (ids: string[]) => void;
  onClear: () => void;
}

/**
 * 标签多选批量操作：常驻在右侧信息面板内（不浮在主区底部）。
 * 移动关联与删除（含仅清除关联）都作用于选中集合。
 */
export function TagBatchPanel({
  selectedIds,
  tags,
  filteredIds,
  onSelect,
  onClear,
}: TagBatchPanelProps) {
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
        <TagBatchActions selectedIds={selectedIds} tags={tags} onDone={onClear} />

        <div className="space-y-1.5 border-t border-border/70 pt-3">
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            disabled={filteredIds.length === 0}
            onClick={() => onSelect(filteredIds)}
          >
            {" "}{translate("全选")}{" "}</Button>
          <Button variant="outline" size="sm" className="w-full" onClick={onClear}>
            {" "}{translate("清空选择")}{" "}</Button>
        </div>
      </div>
    </aside>
  );
}
