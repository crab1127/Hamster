import { X } from "lucide-react";
import { MEDIA_KIND_LABELS, USAGE_STATUS_OPTIONS, type LibraryFilter } from "./filters";

interface FilterChipsProps {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  onClearAll: () => void;
}

interface Chip {
  key: string;
  label: string;
  swatch?: string;
  onRemove: () => void;
}

function rangeLabel(name: string, min: string, max: string, unit: string): string | null {
  const hasMin = min.trim() !== "";
  const hasMax = max.trim() !== "";
  if (!hasMin && !hasMax) {
    return null;
  }
  if (hasMin && hasMax) {
    return `${name} ${min}–${max}${unit}`;
  }
  return hasMin ? `${name} ≥ ${min}${unit}` : `${name} ≤ ${max}${unit}`;
}

/** 已生效条件的可删除标签行：让用户知道“为什么只剩这几条”，并能单条撤掉。 */
export function FilterChips({ filter, onChange, onClearAll }: FilterChipsProps) {
  const chips: Chip[] = [];

  if (filter.kinds.length > 0) {
    chips.push({
      key: "kinds",
      label: filter.kinds.map((kind) => MEDIA_KIND_LABELS[kind]).join("、"),
      onRemove: () => onChange({ kinds: [] }),
    });
  }

  const width = rangeLabel("宽", filter.minWidth, filter.maxWidth, "px");
  if (width) {
    chips.push({ key: "width", label: width, onRemove: () => onChange({ minWidth: "", maxWidth: "" }) });
  }

  const duration = rangeLabel("时长", filter.minDuration, filter.maxDuration, "s");
  if (duration) {
    chips.push({
      key: "duration",
      label: duration,
      onRemove: () => onChange({ minDuration: "", maxDuration: "" }),
    });
  }

  const size = rangeLabel("大小", filter.minSize, filter.maxSize, "MB");
  if (size) {
    chips.push({ key: "size", label: size, onRemove: () => onChange({ minSize: "", maxSize: "" }) });
  }

  if (filter.usageStatus !== "") {
    const option = USAGE_STATUS_OPTIONS.find((item) => item.value === filter.usageStatus);
    chips.push({
      key: "status",
      label: option?.label ?? filter.usageStatus,
      onRemove: () => onChange({ usageStatus: "" }),
    });
  }

  if (filter.platformSource.trim()) {
    chips.push({
      key: "source",
      label: filter.platformSource.trim(),
      onRemove: () => onChange({ platformSource: "" }),
    });
  }

  for (const tag of filter.tags) {
    chips.push({
      key: `tag:${tag}`,
      label: tag,
      onRemove: () => onChange({ tags: filter.tags.filter((item) => item !== tag) }),
    });
  }

  if (filter.color) {
    chips.push({
      key: "color",
      label: filter.color,
      swatch: filter.color.length >= 4 ? filter.color : undefined,
      onRemove: () => onChange({ color: "" }),
    });
  }

  if (filter.similarTo.trim()) {
    chips.push({
      key: "similar",
      label: "以图找相似",
      onRemove: () => onChange({ similarTo: "" }),
    });
  }

  // 关键词已在顶栏搜索框；仅语义模式额外标一下引擎。
  if (filter.semantic && filter.query.trim()) {
    chips.push({
      key: "semantic",
      label: filter.engine === "text" ? "描述语义" : filter.engine === "subtitle" ? "台词语义" : "视觉语义",
      onRemove: () => onChange({ semantic: false }),
    });
  }

  if (chips.length === 0) {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pb-1 pt-0.5 text-[11px]">
      {chips.map((chip) => (
        <span
          key={chip.key}
          className="flex h-6 items-center gap-1 rounded-full bg-muted/70 pl-2.5 pr-0.5 text-foreground/80"
        >
          {chip.swatch && (
            <span
              aria-hidden
              className="size-2 rounded-full border border-border"
              style={{ backgroundColor: chip.swatch }}
            />
          )}
          {chip.label}
          <button
            type="button"
            aria-label={`移除筛选：${chip.label}`}
            onClick={chip.onRemove}
            className="flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground"
          >
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      {chips.length > 1 && (
        <button
          type="button"
          onClick={onClearAll}
          className="ml-0.5 text-muted-foreground transition-colors hover:text-foreground"
        >
          清空
        </button>
      )}
    </div>
  );
}
