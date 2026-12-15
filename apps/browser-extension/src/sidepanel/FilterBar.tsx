import { useMemo } from "react";
import { useTranslation } from "@hdm/i18n/react";
import { ChevronDown, FilterX } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { DEFAULT_FILTER, listExts, TINY_EDGE } from "@/shared/media";
import type {
  MediaFilter,
  MediaItem,
  MediaKind,
  MediaSort,
  OrientationFilter,
  ResolutionFilter,
  SizeFilter,
} from "@/shared/media";

/**
 * 嗅探结果筛选条（迭代 23）。
 *
 * 为什么是「一排小下拉」而不是侧栏里再开一个筛选抽屉：侧栏本身只有 320–480px 宽，
 * 抽屉一开就什么都看不见了。参考实现（`anycdm` side-panel 的 filter.tsx）用的也是
 * 平铺的一排：类型分段 + 尺寸 / 格式 / 方向各一个下拉。
 *
 * 这里的下拉一律用**原生 `<select>`**：侧栏是长期挂着的面板，Radix 的浮层要处理
 * 焦点陷阱与 portal 定位，在这个尺寸下得不偿失（`App.tsx` 的排序原本就是原生 select）。
 */

const KIND_TABS: { value: MediaKind | "all"; labelKey: string }[] = [
  { value: "all", labelKey: "filters.kinds.all" },
  { value: "image", labelKey: "filters.kinds.image" },
  { value: "video", labelKey: "filters.kinds.video" },
  { value: "audio", labelKey: "filters.kinds.audio" },
];

const RESOLUTION_OPTIONS: { value: ResolutionFilter; labelKey: string }[] = [
  { value: "all", labelKey: "filters.resolution.all" },
  { value: "720", labelKey: "filters.resolution.720" },
  { value: "1080", labelKey: "filters.resolution.1080" },
  { value: "2k", labelKey: "filters.resolution.2k" },
  { value: "4k", labelKey: "filters.resolution.4k" },
  { value: "custom", labelKey: "filters.resolution.custom" },
];

const SIZE_OPTIONS: { value: SizeFilter; labelKey: string }[] = [
  { value: "all", labelKey: "filters.size.all" },
  { value: "small", labelKey: "filters.size.small" },
  { value: "medium", labelKey: "filters.size.medium" },
  { value: "large", labelKey: "filters.size.large" },
  { value: "xl", labelKey: "filters.size.xl" },
  { value: "custom", labelKey: "filters.size.custom" },
];

const ORIENTATION_OPTIONS: { value: OrientationFilter; labelKey: string }[] = [
  { value: "all", labelKey: "filters.orientation.all" },
  { value: "landscape", labelKey: "filters.orientation.landscape" },
  { value: "portrait", labelKey: "filters.orientation.portrait" },
  { value: "square", labelKey: "filters.orientation.square" },
];

const SORT_OPTIONS: { value: MediaSort; labelKey: string }[] = [
  { value: "default", labelKey: "filters.sort.default" },
  { value: "size", labelKey: "filters.sort.size" },
  { value: "dimensions", labelKey: "filters.sort.dimensions" },
  { value: "duration", labelKey: "filters.sort.duration" },
];

interface SelectProps<T extends string> {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
  /** 选中项不是默认值时高亮，让用户一眼看出「现在有筛选」。 */
  active?: boolean;
}

function CompactSelect<T extends string>({
  value,
  options,
  onChange,
  label,
  active = false,
}: SelectProps<T>) {
  return (
    <div
      className={`relative flex items-center rounded-md border ${
        active ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground"
      }`}
    >
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        aria-label={label}
        className="appearance-none bg-transparent py-0.5 pl-1.5 pr-5 text-[11px] text-foreground outline-none"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-1 size-3 opacity-60" />
    </div>
  );
}

interface FilterBarProps {
  filter: MediaFilter;
  onChange: (next: MediaFilter) => void;
  sort: MediaSort;
  onSortChange: (next: MediaSort) => void;
  /** 已合并的条目：用来算各类型条数、扩展名列表与小图数量。 */
  items: MediaItem[];
  counts: Record<MediaKind | "all", number>;
  tinyCount: number;
  /** 当前筛选后还剩多少条，显示在右侧。 */
  shown: number;
}

export function FilterBar({
  filter,
  onChange,
  sort,
  onSortChange,
  items,
  counts,
  tinyCount,
  shown,
}: FilterBarProps) {
  const { t } = useTranslation("panel");
  const { t: tc } = useTranslation();
  const exts = useMemo(() => listExts(items), [items]);
  const patch = (part: Partial<MediaFilter>) => onChange({ ...filter, ...part });
  const dirty =
    filter.kind !== "all" ||
    filter.resolution !== "all" ||
    filter.size !== "all" ||
    filter.ext !== "" ||
    filter.orientation !== "all" ||
    filter.hideTiny;

  const kindTabs = KIND_TABS.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const resolutionOptions = RESOLUTION_OPTIONS.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const sizeOptions = SIZE_OPTIONS.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const orientationOptions = ORIENTATION_OPTIONS.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
  const sortOptions = SORT_OPTIONS.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));

  return (
    <div className="space-y-1.5 border-b px-3 py-2">
      {/* 类型：带条数，点一下就知道这类有多少。 */}
      <div className="flex flex-wrap items-center gap-1">
        {kindTabs.map((option) => {
          const active = filter.kind === option.value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => patch({ kind: option.value })}
              aria-pressed={active}
              className={`rounded-full px-2 py-0.5 text-[11px] transition-colors ${
                active
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:bg-muted/70"
              }`}
            >
              {option.label}
              <span className="ml-1 tabular-nums opacity-70">{counts[option.value]}</span>
            </button>
          );
        })}
        <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
          {t("filters.shown", { count: shown })}
        </span>
      </div>

      {/* 分辨率 / 大小 / 格式 / 方向 / 排序。 */}
      <div className="flex flex-wrap items-center gap-1">
        <CompactSelect
          value={filter.resolution}
          options={resolutionOptions}
          onChange={(resolution) => patch({ resolution })}
          label={t("filters.resolution.aria")}
          active={filter.resolution !== "all"}
        />
        <CompactSelect
          value={filter.size}
          options={sizeOptions}
          onChange={(size) => patch({ size })}
          label={t("filters.size.aria")}
          active={filter.size !== "all"}
        />
        {exts.length > 1 && (
          <CompactSelect
            value={filter.ext}
            options={[
              { value: "", label: t("filters.format") },
              ...exts.map((ext) => ({ value: ext, label: ext.toUpperCase() })),
            ]}
            onChange={(ext) => patch({ ext })}
            label={t("filters.formatAria")}
            active={filter.ext !== ""}
          />
        )}
        {filter.kind !== "audio" && (
          <CompactSelect
            value={filter.orientation}
            options={orientationOptions}
            onChange={(orientation) => patch({ orientation })}
            label={t("filters.orientation.aria")}
            active={filter.orientation !== "all"}
          />
        )}
        <CompactSelect
          value={sort}
          options={sortOptions}
          onChange={onSortChange}
          label={t("filters.sort.aria")}
          active={sort !== "default"}
        />
        {dirty && (
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_FILTER })}
            title={t("filters.clearTitle")}
            className="flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-muted"
          >
            <FilterX className="size-3" />
            {tc("action.clear")}
          </button>
        )}
      </div>

      {/* 自定义阈值与「隐藏小图」：只在需要时占位置，平时不挤。 */}
      {(filter.resolution === "custom" || filter.size === "custom" || tinyCount > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {filter.resolution === "custom" && (
            <label className="flex items-center gap-1">
              {t("filters.minEdge")}
              <input
                type="number"
                min={16}
                max={8192}
                step={16}
                value={filter.minEdge}
                onChange={(event) =>
                  patch({ minEdge: Number.parseInt(event.target.value, 10) || 0 })
                }
                className="w-14 rounded border bg-background px-1 py-0.5 text-[11px] text-foreground"
              />
              px
            </label>
          )}
          {filter.size === "custom" && (
            <label className="flex items-center gap-1">
              {t("filters.minSize")}
              <input
                type="number"
                min={0}
                step={64}
                value={Math.round(filter.minSize / 1024)}
                onChange={(event) =>
                  patch({ minSize: (Number.parseInt(event.target.value, 10) || 0) * 1024 })
                }
                className="w-14 rounded border bg-background px-1 py-0.5 text-[11px] text-foreground"
              />
              KB
            </label>
          )}
          {tinyCount > 0 && (
            <label className="flex cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={filter.hideTiny}
                onChange={(event) => patch({ hideTiny: event.target.checked })}
                className="size-3 accent-primary"
              />
              {t("filters.hideTiny", { edge: TINY_EDGE, count: tinyCount })}
            </label>
          )}
        </div>
      )}
    </div>
  );
}

/** 筛选后为空时给一条能直接点的出口（与 `FilterBar` 同处一个文件，避免散落）。 */
export function FilterEmpty({ onClear }: { onClear: () => void }) {
  const { t } = useTranslation("panel");
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <p className="text-xs font-medium">{t("filters.emptyTitle")}</p>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("filters.emptyDesc")}
      </p>
      <Button variant="outline" size="xs" onClick={onClear}>
        {t("filters.clearFilter")}
      </Button>
    </div>
  );
}
