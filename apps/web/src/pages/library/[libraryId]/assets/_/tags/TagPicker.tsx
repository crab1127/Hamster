import { translate } from "@/i18n";
import { Check, Tag, Tags } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@hdm/ui/components/popover";
import type { TagDTO } from "@/api/types";

interface TagPickerProps {
  tags: TagDTO[];
  /** 已选中的标签 id。 */
  value: string[];
  onChange: (tagIds: string[]) => void;
  label?: string;
  disabled?: boolean;
  /** 批量打标用：只“添加”，不清空已有。 */
  hint?: string;
}

/** 多选标签弹层，详情抽屉与批量操作共用。 */
export function TagPicker({
  tags,
  value,
  onChange,
  label = translate("标签"),
  disabled = false,
  hint,
}: TagPickerProps) {
  const toggle = (id: string) => {
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  };

  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        className="flex h-8 items-center gap-1.5 border border-input bg-transparent px-2 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
      >
        <Tags className="size-3.5" aria-hidden />
        {label}
        {value.length > 0 && (
          <span className="rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">
            {value.length}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-2">
        <PopoverHeader className="mb-1 px-1">
          <PopoverTitle className="text-xs">{label}</PopoverTitle>
          {hint && <PopoverDescription className="text-[11px]">{hint}</PopoverDescription>}
        </PopoverHeader>
        <div className="max-h-60 overflow-y-auto">
          {tags.length === 0 && (
            <p className="px-1 py-2 text-[11px] text-muted-foreground">
              {" "}{translate("还没有标签。先到「标签管理」页批量添加。")}{" "}</p>
          )}
          {tags.map((tag) => {
            const active = value.includes(tag.id);
            return (
              <button
                key={tag.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggle(tag.id)}
                className={
                  "flex w-full items-center gap-2 px-1.5 py-1 text-left text-xs transition-colors " +
                  (active ? "bg-muted font-medium" : "hover:bg-muted/60")
                }
              >
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: tag.color }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate">{tag.name}</span>
                {active && <Check className="size-3 shrink-0" aria-hidden />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 只读的标签胶囊，详情抽屉里显示已打标签。 */
export function TagPill({ tag }: { tag: TagDTO }) {
  return (
    <span className="inline-flex items-center gap-1 border border-border px-1.5 py-0.5 text-[11px]">
      <Tag className="size-2.5" style={{ color: tag.color }} aria-hidden />
      {tag.name}
    </span>
  );
}
