import { translate } from "@/i18n";
/**
 * 浮层里「筛选条件」各分组的下拉面板内容。
 * 所有改动即时写回 filter（非法区间由服务端返回 400）；底部统一带「排除」开关。
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Input } from "@hdm/ui/components/input";
import type { TagDTO } from "@/api/types";
import {
  COLOR_SWATCHES,
  EXTENSION_GROUPS,
  MEDIA_KINDS,
  MEDIA_KIND_EXTENSIONS,
  MEDIA_KIND_LABELS,
  MODIFIED_WITHIN_OPTIONS,
  ORIENTATION_OPTIONS,
  RATING_OPTIONS,
  USAGE_STATUS_OPTIONS,
  normalizeExtension,
  sanitizeHex,
  type FilterGroup,
  type LibraryFilter,
  type MediaKind,
} from "./filters";
import { FILTER_GROUP_LABELS, isGroupExcluded, setGroupExcluded } from "./filterChips";

interface FilterEditorPanelProps {
  group: FilterGroup;
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  tags: TagDTO[];
  tagsLoading?: boolean;
  onClose: () => void;
}

const SIZE_PRESETS = [
  { label: translate("小于 1 MB"), minSize: "", maxSize: "1" },
  { label: translate("大于 1 MB"), minSize: "1", maxSize: "" },
  { label: translate("大于 10 MB"), minSize: "10", maxSize: "" },
  { label: translate("大于 100 MB"), minSize: "100", maxSize: "" },
  { label: translate("大于 1 GB"), minSize: "1024", maxSize: "" },
];

const DURATION_PRESETS = [
  { label: translate("小于 10 秒"), min: "", max: "10" },
  { label: translate("10–60 秒"), min: "10", max: "60" },
  { label: translate("大于 1 分钟"), min: "60", max: "" },
  { label: translate("大于 5 分钟"), min: "300", max: "" },
];

const WIDTH_PRESETS = [
  { label: translate("小于 720 px"), min: "", max: "720" },
  { label: translate("大于 1080 px"), min: "1080", max: "" },
  { label: translate("大于 1920 px"), min: "1920", max: "" },
  { label: translate("大于 4K"), min: "3840", max: "" },
];

const HEIGHT_PRESETS = [
  { label: translate("小于 720 px"), min: "", max: "720" },
  { label: translate("大于 1080 px"), min: "1080", max: "" },
  { label: translate("大于 1920 px"), min: "1920", max: "" },
  { label: translate("大于 2160 px"), min: "2160", max: "" },
];

const LONG_EDGE_PRESETS = [
  { label: "1K", min: "1024", max: "" },
  { label: "2K", min: "2048", max: "" },
  { label: "4K", min: "3840", max: "" },
];

function TogglePill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={
        "flex h-7 items-center rounded-md border px-2.5 text-xs transition-colors " +
        (active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground")
      }
    >
      {children}
    </button>
  );
}

function RangeInputs({
  label,
  unit,
  minValue,
  maxValue,
  onMinChange,
  onMaxChange,
}: {
  label: string;
  unit: string;
  minValue: string;
  maxValue: string;
  onMinChange: (value: string) => void;
  onMaxChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <Input
        inputMode="decimal"
        value={minValue}
        placeholder={translate("最小")}
        aria-label={translate("{{p0}}最小值", { p0: label })}
        onChange={(event) => onMinChange(event.target.value)}
        className="h-7 w-20 px-2"
      />
      <span className="text-muted-foreground">–</span>
      <Input
        inputMode="decimal"
        value={maxValue}
        placeholder={translate("最大")}
        aria-label={translate("{{p0}}最大值", { p0: label })}
        onChange={(event) => onMaxChange(event.target.value)}
        className="h-7 w-20 px-2"
      />
      <span className="shrink-0 text-[11px] text-muted-foreground">{unit}</span>
    </div>
  );
}

function ExcludeToggle({
  excluded,
  onChange,
}: {
  excluded: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="mt-2.5 flex cursor-pointer select-none items-center gap-1.5 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
      <input
        type="checkbox"
        checked={excluded}
        onChange={(event) => onChange(event.target.checked)}
        className="size-3.5 accent-primary"
      />
      {" "}{translate("排除")}{" "}<span className="text-muted-foreground/70">{translate("（取反：不包含所选条件）")}</span>
    </label>
  );
}

/** 格式面板顶部：逗号/空格分隔直接输入后缀名，失焦或回车提交。 */
function ExtensionsInput({
  extensions,
  onCommit,
}: {
  extensions: string[];
  onCommit: (next: string[]) => void;
}) {
  const [text, setText] = useState(extensions.join(", "));
  const editingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) {
      setText(extensions.join(", "));
    }
  }, [extensions]);

  const commit = (raw: string) => {
    const next = Array.from(
      new Set(
        raw
          .split(/[\s,，]+/)
          .map(normalizeExtension)
          .filter((ext) => ext.length > 0),
      ),
    );
    onCommit(next);
  };

  return (
    <Input
      value={text}
      placeholder="png, jpg, mp4"
      aria-label={translate("按后缀名筛选")}
      onFocus={() => {
        editingRef.current = true;
      }}
      onBlur={(event) => {
        editingRef.current = false;
        commit(event.target.value);
      }}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          editingRef.current = false;
          commit(event.currentTarget.value);
          event.currentTarget.blur();
        }
      }}
      className="h-7 px-2"
    />
  );
}

function kindFullySelected(extensions: string[], kind: MediaKind): boolean {
  const group = MEDIA_KIND_EXTENSIONS[kind];
  return group.length > 0 && group.every((ext) => extensions.includes(ext));
}

function EditorBody({
  group,
  filter,
  onChange,
  tags,
  tagsLoading,
}: Omit<FilterEditorPanelProps, "onClose">) {
  switch (group) {
    case "kinds":
      return (
        <div className="flex flex-wrap gap-1.5">
          {MEDIA_KINDS.map((kind) => {
            const active = kindFullySelected(filter.extensions, kind);
            return (
              <TogglePill
                key={kind}
                active={active}
                onClick={() => {
                  const groupExtensions = MEDIA_KIND_EXTENSIONS[kind];
                  if (active) {
                    const remove = new Set(groupExtensions);
                    onChange({
                      extensions: filter.extensions.filter((ext) => !remove.has(ext)),
                    });
                  } else {
                    onChange({
                      extensions: Array.from(
                        new Set([...filter.extensions, ...groupExtensions]),
                      ),
                    });
                  }
                }}
              >
                {MEDIA_KIND_LABELS[kind]}
              </TogglePill>
            );
          })}
        </div>
      );

    case "extensions": {
      const toggleExtension = (ext: string) => {
        onChange({
          extensions: filter.extensions.includes(ext)
            ? filter.extensions.filter((item) => item !== ext)
            : [...filter.extensions, ext],
        });
      };
      const toggleGroup = (groupExtensions: string[], allSelected: boolean) => {
        if (allSelected) {
          const remove = new Set(groupExtensions);
          onChange({ extensions: filter.extensions.filter((ext) => !remove.has(ext)) });
        } else {
          onChange({
            extensions: Array.from(new Set([...filter.extensions, ...groupExtensions])),
          });
        }
      };
      return (
        <div className="flex flex-col gap-2">
          <ExtensionsInput
            extensions={filter.extensions}
            onCommit={(next) => onChange({ extensions: next })}
          />
          <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
            {EXTENSION_GROUPS.map((extensionGroup) => {
              const selectedCount = extensionGroup.extensions.filter((ext) =>
                filter.extensions.includes(ext),
              ).length;
              const allSelected = selectedCount === extensionGroup.extensions.length;
              return (
                <div key={extensionGroup.kind}>
                  <label className="flex cursor-pointer select-none items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={() => toggleGroup(extensionGroup.extensions, allSelected)}
                      className="size-3.5 accent-primary"
                    />
                    <span className="text-[11px] font-medium text-foreground/80">
                      {extensionGroup.label}
                    </span>
                  </label>
                  <div className="mt-1 flex flex-wrap gap-1 pl-5">
                    {extensionGroup.extensions.map((ext) => {
                      const active = filter.extensions.includes(ext);
                      return (
                        <button
                          key={ext}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleExtension(ext)}
                          className={
                            "flex h-6 items-center rounded-md border px-1.5 font-mono text-[11px] transition-colors " +
                            (active
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border text-muted-foreground hover:text-foreground")
                          }
                        >
                          {ext}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    case "rating":
      return (
        <div className="flex flex-wrap gap-1.5">
          {RATING_OPTIONS.map((option) => {
            const active = filter.ratings.includes(option.value);
            return (
              <TogglePill
                key={option.value}
                active={active}
                onClick={() =>
                  onChange({
                    ratings: active
                      ? filter.ratings.filter((value) => value !== option.value)
                      : [...filter.ratings, option.value].sort((a, b) => a - b),
                  })
                }
              >
                {option.label}
              </TogglePill>
            );
          })}
        </div>
      );

    case "shape":
      return (
        <div className="flex flex-wrap gap-1.5">
          {ORIENTATION_OPTIONS.map((option) => {
            const active = filter.orientations.includes(option.value);
            return (
              <TogglePill
                key={option.value}
                active={active}
                onClick={() =>
                  onChange({
                    orientations: active
                      ? filter.orientations.filter((value) => value !== option.value)
                      : [...filter.orientations, option.value],
                  })
                }
              >
                {option.label}
              </TogglePill>
            );
          })}
        </div>
      );

    case "size":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {SIZE_PRESETS.map((preset) => {
              const active =
                filter.minSize === preset.minSize && filter.maxSize === preset.maxSize;
              return (
                <TogglePill
                  key={preset.label}
                  active={active}
                  onClick={() =>
                    onChange(
                      active
                        ? { minSize: "", maxSize: "" }
                        : { minSize: preset.minSize, maxSize: preset.maxSize },
                    )
                  }
                >
                  {preset.label}
                </TogglePill>
              );
            })}
          </div>
          <RangeInputs
            label={translate("自定义")}
            unit="MB"
            minValue={filter.minSize}
            maxValue={filter.maxSize}
            onMinChange={(value) => onChange({ minSize: value })}
            onMaxChange={(value) => onChange({ maxSize: value })}
          />
        </div>
      );

    case "duration":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {DURATION_PRESETS.map((preset) => {
              const active =
                filter.minDuration === preset.min && filter.maxDuration === preset.max;
              return (
                <TogglePill
                  key={preset.label}
                  active={active}
                  onClick={() =>
                    onChange(
                      active
                        ? { minDuration: "", maxDuration: "" }
                        : { minDuration: preset.min, maxDuration: preset.max },
                    )
                  }
                >
                  {preset.label}
                </TogglePill>
              );
            })}
          </div>
          <RangeInputs
            label={translate("自定义")}
            unit={translate("秒")}
            minValue={filter.minDuration}
            maxValue={filter.maxDuration}
            onMinChange={(value) => onChange({ minDuration: value })}
            onMaxChange={(value) => onChange({ maxDuration: value })}
          />
        </div>
      );

    case "modified":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {MODIFIED_WITHIN_OPTIONS.map((option) => {
              const active = filter.modifiedWithin === option.value;
              return (
                <TogglePill
                  key={option.value}
                  active={active}
                  onClick={() =>
                    onChange(
                      active
                        ? { modifiedWithin: "", modifiedAfter: "", modifiedBefore: "" }
                        : { modifiedWithin: option.value, modifiedAfter: "", modifiedBefore: "" },
                    )
                  }
                >
                  {option.label}
                </TogglePill>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">{translate("自定义")}</span>
            <Input
              type="date"
              value={filter.modifiedAfter}
              aria-label={translate("修改日期起")}
              onChange={(event) =>
                onChange({
                  modifiedWithin: "",
                  modifiedAfter: event.target.value,
                })
              }
              className="h-7 w-[8.5rem] px-2"
            />
            <span className="text-muted-foreground">–</span>
            <Input
              type="date"
              value={filter.modifiedBefore}
              aria-label={translate("修改日期止")}
              onChange={(event) =>
                onChange({
                  modifiedWithin: "",
                  modifiedBefore: event.target.value,
                })
              }
              className="h-7 w-[8.5rem] px-2"
            />
          </div>
        </div>
      );

    case "width":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {WIDTH_PRESETS.map((preset) => {
              const active =
                filter.minWidth === preset.min && filter.maxWidth === preset.max;
              return (
                <TogglePill
                  key={preset.label}
                  active={active}
                  onClick={() =>
                    onChange(
                      active
                        ? { minWidth: "", maxWidth: "" }
                        : { minWidth: preset.min, maxWidth: preset.max },
                    )
                  }
                >
                  {preset.label}
                </TogglePill>
              );
            })}
          </div>
          <RangeInputs
            label={translate("自定义")}
            unit="px"
            minValue={filter.minWidth}
            maxValue={filter.maxWidth}
            onMinChange={(value) => onChange({ minWidth: value })}
            onMaxChange={(value) => onChange({ maxWidth: value })}
          />
        </div>
      );

    case "height":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {HEIGHT_PRESETS.map((preset) => {
              const active =
                filter.minHeight === preset.min && filter.maxHeight === preset.max;
              return (
                <TogglePill
                  key={preset.label}
                  active={active}
                  onClick={() =>
                    onChange(
                      active
                        ? { minHeight: "", maxHeight: "" }
                        : { minHeight: preset.min, maxHeight: preset.max },
                    )
                  }
                >
                  {preset.label}
                </TogglePill>
              );
            })}
          </div>
          <RangeInputs
            label={translate("自定义")}
            unit="px"
            minValue={filter.minHeight}
            maxValue={filter.maxHeight}
            onMinChange={(value) => onChange({ minHeight: value })}
            onMaxChange={(value) => onChange({ maxHeight: value })}
          />
        </div>
      );

    case "longEdge":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {LONG_EDGE_PRESETS.map((preset) => {
              const active =
                filter.minLongEdge === preset.min && filter.maxLongEdge === preset.max;
              return (
                <TogglePill
                  key={preset.label}
                  active={active}
                  onClick={() =>
                    onChange(
                      active
                        ? { minLongEdge: "", maxLongEdge: "" }
                        : { minLongEdge: preset.min, maxLongEdge: preset.max },
                    )
                  }
                >
                  {preset.label}
                </TogglePill>
              );
            })}
          </div>
          <RangeInputs
            label={translate("自定义")}
            unit="px"
            minValue={filter.minLongEdge}
            maxValue={filter.maxLongEdge}
            onMinChange={(value) => onChange({ minLongEdge: value })}
            onMaxChange={(value) => onChange({ maxLongEdge: value })}
          />
        </div>
      );

    case "status":
      return (
        <div className="flex flex-wrap gap-1.5">
          {USAGE_STATUS_OPTIONS.map((option) => (
            <TogglePill
              key={option.value || "all"}
              active={filter.usageStatus === option.value}
              onClick={() => onChange({ usageStatus: option.value })}
            >
              {option.label}
            </TogglePill>
          ))}
        </div>
      );

    case "source":
      return (
        <Input
          value={filter.platformSource}
          placeholder={translate("如 bilibili / douyin")}
          aria-label={translate("平台来源")}
          onChange={(event) => onChange({ platformSource: event.target.value })}
          className="h-7 px-2"
        />
      );

    case "color":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {COLOR_SWATCHES.map((swatch) => {
              const active = filter.color.toLowerCase() === swatch.hex;
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  title={swatch.label}
                  aria-label={swatch.label}
                  aria-pressed={active}
                  onClick={() => onChange({ color: active ? "" : swatch.hex })}
                  className={
                    "size-6 rounded-md border-2 transition-shadow " +
                    (active
                      ? "border-primary ring-2 ring-ring/40"
                      : "border-border hover:ring-1 hover:ring-ring/30")
                  }
                  style={{ backgroundColor: swatch.hex }}
                />
              );
            })}
          </div>
          <div className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-7 shrink-0 rounded-md border border-border"
              style={{
                backgroundColor: filter.color.length >= 4 ? filter.color : "transparent",
              }}
            />
            <Input
              value={filter.color}
              placeholder={translate("#ff5722 或 #f5")}
              aria-label={translate("颜色（含相近色）")}
              onChange={(event) => onChange({ color: sanitizeHex(event.target.value) })}
              className="h-7 px-2 font-mono"
            />
          </div>
          <p className="text-[10px] text-muted-foreground">{translate("按主色 HEX 前缀匹配，也可只填前几位近似筛选")}</p>
        </div>
      );

    case "tags":
      if (tagsLoading) {
        return <span className="text-[11px] text-muted-foreground">{translate("加载标签…")}</span>;
      }
      if (tags.length === 0) {
        return <span className="text-[11px] text-muted-foreground">{translate("还没有标签")}</span>;
      }
      return (
        <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
          {tags.map((tag) => {
            const active = filter.tags.includes(tag.name);
            return (
              <button
                key={tag.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onChange({
                    tags: active
                      ? filter.tags.filter((item) => item !== tag.name)
                      : [...filter.tags, tag.name],
                  })
                }
                className={
                  "flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors " +
                  (active
                    ? "border-primary bg-primary/10 text-foreground"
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
      );
  }
}

export function FilterEditorPanel({
  group,
  filter,
  onChange,
  tags,
  tagsLoading,
  onClose,
}: FilterEditorPanelProps) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-muted/30 p-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-foreground/80">
          {FILTER_GROUP_LABELS[group]}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {" "}{translate("完成")}{" "}</button>
      </div>
      <EditorBody
        group={group}
        filter={filter}
        onChange={onChange}
        tags={tags}
        tagsLoading={tagsLoading}
      />
      <ExcludeToggle
        excluded={isGroupExcluded(filter, group)}
        onChange={(next) => onChange(setGroupExcluded(filter, group, next))}
      />
    </div>
  );
}
