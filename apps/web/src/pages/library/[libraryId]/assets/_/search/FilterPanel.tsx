import type { ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { Input } from "@hdm/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@hdm/ui/components/popover";
import type { TagDTO } from "@/api/types";
import {
  MEDIA_KIND_LABELS,
  USAGE_STATUS_OPTIONS,
  countActiveFilters,
  sanitizeHex,
  type LibraryFilter,
  type MediaKind,
} from "./filters";

interface FilterPanelProps {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  onReset: () => void;
  tags: TagDTO[];
  tagsLoading?: boolean;
  /** 合条内用图标触发；默认仍是「筛选」文字按钮。 */
  trigger?: "button" | "icon";
}

const KINDS: MediaKind[] = ["image", "video", "audio"];

function SectionLabel({ children }: { children: ReactNode }) {
  return <span className="text-[11px] font-medium text-muted-foreground">{children}</span>;
}

interface RangeRowProps {
  label: string;
  unit: string;
  minValue: string;
  maxValue: string;
  onMinChange: (value: string) => void;
  onMaxChange: (value: string) => void;
}

/** 区间输入：两个数字框 + 单位。不校验大小关系，非法组合由服务端返回 400 提示。 */
function RangeRow({ label, unit, minValue, maxValue, onMinChange, onMaxChange }: RangeRowProps) {
  return (
    <div className="flex flex-col gap-1">
      <SectionLabel>{label}</SectionLabel>
      <div className="flex items-center gap-1.5">
        <Input
          inputMode="decimal"
          value={minValue}
          placeholder="最小"
          aria-label={`${label}最小值`}
          onChange={(event) => onMinChange(event.target.value)}
          className="h-7 px-2"
        />
        <span className="text-muted-foreground">–</span>
        <Input
          inputMode="decimal"
          value={maxValue}
          placeholder="最大"
          aria-label={`${label}最大值`}
          onChange={(event) => onMaxChange(event.target.value)}
          className="h-7 px-2"
        />
        <span className="w-6 shrink-0 text-[11px] text-muted-foreground">{unit}</span>
      </div>
    </div>
  );
}

export function FilterPanel({
  filter,
  onChange,
  onReset,
  tags,
  tagsLoading,
  trigger = "button",
}: FilterPanelProps) {
  const activeCount = countActiveFilters(filter);

  const toggleKind = (kind: MediaKind) => {
    onChange({
      kinds: filter.kinds.includes(kind)
        ? filter.kinds.filter((item) => item !== kind)
        : [...filter.kinds, kind],
    });
  };

  const toggleTag = (name: string) => {
    onChange({
      tags: filter.tags.includes(name)
        ? filter.tags.filter((item) => item !== name)
        : [...filter.tags, name],
    });
  };

  return (
    <Popover>
      {trigger === "icon" ? (
        <PopoverTrigger
          aria-label="筛选"
          title="筛选"
          className="relative flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
          {activeCount > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] leading-none text-primary-foreground">
              {activeCount > 9 ? "9+" : activeCount}
            </span>
          )}
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          render={
            <Button variant="outline" size="sm">
              筛选
              {activeCount > 0 && (
                <span className="ml-1 rounded-full bg-primary px-1.5 text-[10px] leading-4 text-primary-foreground">
                  {activeCount}
                </span>
              )}
            </Button>
          }
        />
      )}
      <PopoverContent align="end" className="max-h-[75vh] w-80 overflow-y-auto">
        <PopoverHeader>
          <PopoverTitle>筛选条件</PopoverTitle>
          <PopoverDescription>条件之间是“并且”，同组多选是“或者”。</PopoverDescription>
        </PopoverHeader>

        <div className="flex flex-col gap-1">
          <SectionLabel>类型</SectionLabel>
          <div className="flex gap-1">
            {KINDS.map((kind) => {
              const active = filter.kinds.includes(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleKind(kind)}
                  className={
                    "h-7 flex-1 border text-xs transition-colors " +
                    (active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border text-muted-foreground hover:border-primary/60 hover:text-foreground")
                  }
                >
                  {MEDIA_KIND_LABELS[kind]}
                </button>
              );
            })}
          </div>
        </div>

        <RangeRow
          label="尺寸（宽）"
          unit="px"
          minValue={filter.minWidth}
          maxValue={filter.maxWidth}
          onMinChange={(value) => onChange({ minWidth: value })}
          onMaxChange={(value) => onChange({ maxWidth: value })}
        />

        <RangeRow
          label="时长"
          unit="秒"
          minValue={filter.minDuration}
          maxValue={filter.maxDuration}
          onMinChange={(value) => onChange({ minDuration: value })}
          onMaxChange={(value) => onChange({ maxDuration: value })}
        />

        <RangeRow
          label="文件大小"
          unit="MB"
          minValue={filter.minSize}
          maxValue={filter.maxSize}
          onMinChange={(value) => onChange({ minSize: value })}
          onMaxChange={(value) => onChange({ maxSize: value })}
        />

        <div className="flex flex-col gap-1">
          <SectionLabel>使用状态</SectionLabel>
          <select
            value={filter.usageStatus}
            aria-label="使用状态"
            onChange={(event) => onChange({ usageStatus: event.target.value })}
            className="h-7 w-full border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50"
          >
            {USAGE_STATUS_OPTIONS.map((option) => (
              <option key={option.value || "all"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <SectionLabel>平台来源</SectionLabel>
          <Input
            value={filter.platformSource}
            placeholder="如 bilibili / douyin"
            aria-label="平台来源"
            onChange={(event) => onChange({ platformSource: event.target.value })}
            className="h-7 px-2"
          />
        </div>

        <div className="flex flex-col gap-1">
          <SectionLabel>颜色（HEX 前缀）</SectionLabel>
          <div className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-7 shrink-0 border border-border"
              style={{ backgroundColor: filter.color.length >= 4 ? filter.color : "transparent" }}
            />
            <Input
              value={filter.color}
              placeholder="#ff5722 或 #f5"
              aria-label="颜色前缀"
              onChange={(event) => onChange({ color: sanitizeHex(event.target.value) })}
              className="h-7 px-2 font-mono"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <SectionLabel>标签（多选为“同时包含”）</SectionLabel>
          {tagsLoading && <span className="text-[11px] text-muted-foreground">加载标签…</span>}
          {!tagsLoading && tags.length === 0 && (
            <span className="text-[11px] text-muted-foreground">还没有标签</span>
          )}
          {tags.length > 0 && (
            <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
              {tags.map((tag) => {
                const active = filter.tags.includes(tag.name);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleTag(tag.name)}
                    className={
                      "flex h-6 items-center gap-1 border px-1.5 text-[11px] transition-colors " +
                      (active
                        ? "border-primary text-foreground"
                        : "border-border text-muted-foreground hover:text-foreground")
                    }
                  >
                    <span
                      aria-hidden
                      className="size-2 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                    {tag.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-2">
          <span className="text-[11px] text-muted-foreground">
            {activeCount > 0 ? `已启用 ${activeCount} 项条件` : "未设置条件"}
          </span>
          <Button variant="ghost" size="sm" disabled={activeCount === 0} onClick={onReset}>
            重置
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
