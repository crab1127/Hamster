import { translate } from "@/i18n";
/**
 * 浮层里「常见筛选」的平铺行：类型（含后缀名面板入口）、评分、形状、颜色、标签。
 * 这些分组选项少、枚举固定，直接平铺点选；每行行尾带一个「排除」切换。
 */

import { useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { Input } from "@hdm/ui/components/input";
import type { TagDTO } from "@/api/types";
import {
  COLOR_SWATCHES,
  MEDIA_KINDS,
  MEDIA_KIND_EXTENSIONS,
  MEDIA_KIND_LABELS,
  ORIENTATION_OPTIONS,
  RATING_OPTIONS,
  looseExtensionsOf,
  sanitizeHex,
  type FlatFilterGroup,
  type LibraryFilter,
  type MediaKind,
} from "./filters";
import { isGroupExcluded, setGroupExcluded } from "./filterChips";

/** 行左侧标签 + 选项 + 行尾「排除」切换的统一骨架。 */
export function FilterRow({
  label,
  excluded,
  onToggleExcluded,
  children,
}: {
  label: string;
  excluded?: boolean;
  onToggleExcluded?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2">
      <span className="flex h-6 w-14 shrink-0 items-center text-[11px] font-semibold text-foreground/80">
        {label}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">{children}</div>
      {onToggleExcluded && (
        <button
          type="button"
          aria-pressed={excluded === true}
          title={translate("排除：取反，不包含所选条件")}
          onClick={onToggleExcluded}
          className={
            "flex h-5 shrink-0 items-center rounded border px-1.5 text-[10px] transition-colors " +
            (excluded
              ? "border-destructive bg-destructive/10 text-destructive"
              : "border-border text-muted-foreground hover:text-foreground")
          }
        >
          {" "}{translate("排除")}{" "}</button>
      )}
    </div>
  );
}

/** 平铺行里的小胶囊按钮；选中用主色浅底，排除态用红色浅底。 */
export function FlatPill({
  active,
  excluded,
  title,
  onClick,
  children,
}: {
  active: boolean;
  excluded?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={
        "flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors " +
        (active
          ? excluded
            ? "border-destructive bg-destructive/10 text-destructive"
            : "border-primary bg-primary/10 font-medium text-foreground"
          : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground")
      }
    >
      {children}
    </button>
  );
}

function compactList(items: string[], limit = 3): string {
  if (items.length <= limit) return items.join("、");
  return translate("{{p0}} 等 {{p1}} 项", { p0: items.slice(0, limit).join("、"), p1: items.length });
}

function kindFullySelected(extensions: string[], kind: MediaKind): boolean {
  const group = MEDIA_KIND_EXTENSIONS[kind];
  return group.length > 0 && group.every((ext) => extensions.includes(ext));
}

function KindsRow({
  filter,
  onChange,
  extensionsOpen,
  onToggleExtensions,
}: {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  extensionsOpen?: boolean;
  onToggleExtensions?: () => void;
}) {
  const excluded = isGroupExcluded(filter, "extensions");
  const loose = looseExtensionsOf(filter.extensions);

  const toggleKind = (kind: MediaKind, active: boolean) => {
    const groupExtensions = MEDIA_KIND_EXTENSIONS[kind];
    if (active) {
      const remove = new Set(groupExtensions);
      onChange({ extensions: filter.extensions.filter((ext) => !remove.has(ext)) });
    } else {
      onChange({
        extensions: Array.from(new Set([...filter.extensions, ...groupExtensions])),
      });
    }
  };

  const clearLoose = () => {
    const keep = new Set(loose);
    const nextExtensions = filter.extensions.filter((ext) => !keep.has(ext));
    const nextExcluded =
      nextExtensions.length === 0
        ? filter.excluded.filter((group) => group !== "extensions")
        : filter.excluded;
    onChange({ extensions: nextExtensions, excluded: nextExcluded });
  };

  return (
    <FilterRow
      label={translate("类型")}
      excluded={excluded}
      onToggleExcluded={() =>
        onChange(setGroupExcluded(filter, "kinds", !excluded))
      }
    >
      {MEDIA_KINDS.map((kind) => {
        const active = kindFullySelected(filter.extensions, kind);
        return (
          <FlatPill
            key={kind}
            active={active}
            excluded={excluded}
            onClick={() => toggleKind(kind, active)}
          >
            {MEDIA_KIND_LABELS[kind]}
          </FlatPill>
        );
      })}

      <button
        type="button"
        aria-expanded={extensionsOpen}
        title={translate("按具体后缀名筛选")}
        onClick={onToggleExtensions}
        className={
          "flex h-6 items-center gap-0.5 rounded-md border border-dashed px-1.5 text-[11px] transition-colors " +
          (extensionsOpen
            ? "border-ring bg-muted/50 text-foreground"
            : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground")
        }
      >
        {" "}{translate("后缀名")}{" "}<ChevronDown
          className={
            "size-3 transition-transform " + (extensionsOpen ? "rotate-180" : "")
          }
          aria-hidden
        />
      </button>

      {loose.length > 0 && (
        <span
          className={
            "flex h-6 items-center gap-1 rounded-md border pl-2 pr-0.5 text-[11px] " +
            (excluded
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-primary/60 bg-primary/10 text-foreground")
          }
        >
          <button
            type="button"
            title={loose.join("、")}
            onClick={onToggleExtensions}
            className="max-w-[10rem] truncate"
          >
            {compactList(loose)}
          </button>
          <button
            type="button"
            aria-label={translate("移除后缀名筛选：{{p0}}", { p0: loose.join("、") })}
            onClick={clearLoose}
            className="flex size-4 shrink-0 items-center justify-center rounded text-current opacity-70 transition-opacity hover:opacity-100"
          >
            <X className="size-3" aria-hidden />
          </button>
        </span>
      )}
    </FilterRow>
  );
}

function RatingRow({
  filter,
  onChange,
}: {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
}) {
  const excluded = isGroupExcluded(filter, "rating");
  return (
    <FilterRow
      label={translate("评分")}
      excluded={excluded}
      onToggleExcluded={() => onChange(setGroupExcluded(filter, "rating", !excluded))}
    >
      {RATING_OPTIONS.map((option) => {
        const active = filter.ratings.includes(option.value);
        return (
          <FlatPill
            key={option.value}
            active={active}
            excluded={excluded}
            onClick={() =>
              onChange({
                ratings: active
                  ? filter.ratings.filter((value) => value !== option.value)
                  : [...filter.ratings, option.value].sort((a, b) => a - b),
              })
            }
          >
            {option.label}
          </FlatPill>
        );
      })}
    </FilterRow>
  );
}

function ShapeRow({
  filter,
  onChange,
}: {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
}) {
  const excluded = isGroupExcluded(filter, "shape");
  return (
    <FilterRow
      label={translate("形状")}
      excluded={excluded}
      onToggleExcluded={() => onChange(setGroupExcluded(filter, "shape", !excluded))}
    >
      {ORIENTATION_OPTIONS.map((option) => {
        const active = filter.orientations.includes(option.value);
        return (
          <FlatPill
            key={option.value}
            active={active}
            excluded={excluded}
            onClick={() =>
              onChange({
                orientations: active
                  ? filter.orientations.filter((value) => value !== option.value)
                  : [...filter.orientations, option.value],
              })
            }
          >
            {option.label}
          </FlatPill>
        );
      })}
    </FilterRow>
  );
}

function ColorRow({
  filter,
  onChange,
}: {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
}) {
  const excluded = isGroupExcluded(filter, "color");
  return (
    <FilterRow
      label={translate("颜色")}
      excluded={excluded}
      onToggleExcluded={() => onChange(setGroupExcluded(filter, "color", !excluded))}
    >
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
              "size-5 rounded border-2 transition-shadow " +
              (active
                ? "border-primary ring-2 ring-ring/40"
                : "border-border hover:ring-1 hover:ring-ring/30")
            }
            style={{ backgroundColor: swatch.hex }}
          />
        );
      })}
      <Input
        value={filter.color}
        placeholder="#ff5722"
        aria-label={translate("颜色（含相近色）")}
        onChange={(event) => onChange({ color: sanitizeHex(event.target.value) })}
        className="h-6 w-[5.5rem] px-1.5 font-mono text-[11px]"
      />
    </FilterRow>
  );
}

const TAGS_COLLAPSED_LIMIT = 8;

function TagsRow({
  filter,
  onChange,
  tags,
  tagsLoading,
}: {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  tags: TagDTO[];
  tagsLoading?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const excluded = isGroupExcluded(filter, "tags");

  if (tagsLoading) {
    return (
      <FilterRow label={translate("标签")}>
        <span className="text-[11px] text-muted-foreground">{translate("加载标签…")}</span>
      </FilterRow>
    );
  }
  if (tags.length === 0) {
    return (
      <FilterRow label={translate("标签")}>
        <span className="text-[11px] text-muted-foreground">{translate("还没有标签")}</span>
      </FilterRow>
    );
  }

  // 折叠时保证已选标签全部可见，剩余名额按原顺序补未选标签，点选不会跳动。
  const collapsed = new Set<string>();
  let budget = TAGS_COLLAPSED_LIMIT;
  for (const tag of tags) {
    if (filter.tags.includes(tag.name)) {
      collapsed.add(tag.name);
      budget -= 1;
    }
  }
  for (const tag of tags) {
    if (budget <= 0) break;
    if (collapsed.has(tag.name)) continue;
    collapsed.add(tag.name);
    budget -= 1;
  }
  const visibleTags = expanded ? tags : tags.filter((tag) => collapsed.has(tag.name));

  return (
    <FilterRow
      label={translate("标签")}
      excluded={excluded}
      onToggleExcluded={() => onChange(setGroupExcluded(filter, "tags", !excluded))}
    >
      {visibleTags.map((tag) => {
        const active = filter.tags.includes(tag.name);
        const nextTags = active
          ? filter.tags.filter((item) => item !== tag.name)
          : [...filter.tags, tag.name];
        return (
          <FlatPill
            key={tag.id}
            active={active}
            excluded={excluded}
            onClick={() =>
              onChange({
                tags: nextTags,
                excluded:
                  nextTags.length === 0
                    ? filter.excluded.filter((group) => group !== "tags")
                    : filter.excluded,
              })
            }
          >
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: tag.color }}
            />
            {tag.name}
          </FlatPill>
        );
      })}
      {tags.length > TAGS_COLLAPSED_LIMIT && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="h-6 px-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {expanded ? translate("收起") : translate("展开全部（{{p0}}）", { p0: tags.length })}
        </button>
      )}
    </FilterRow>
  );
}

export interface FlatFilterRowProps {
  group: FlatFilterGroup;
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  tags: TagDTO[];
  tagsLoading?: boolean;
  extensionsOpen?: boolean;
  onToggleExtensions?: () => void;
}

/** 一行常见筛选：按分组路由到对应的平铺内容。 */
export function FlatFilterRow({
  group,
  filter,
  onChange,
  tags,
  tagsLoading,
  extensionsOpen,
  onToggleExtensions,
}: FlatFilterRowProps) {
  switch (group) {
    case "kinds":
      return (
        <KindsRow
          filter={filter}
          onChange={onChange}
          extensionsOpen={extensionsOpen}
          onToggleExtensions={onToggleExtensions}
        />
      );
    case "rating":
      return <RatingRow filter={filter} onChange={onChange} />;
    case "shape":
      return <ShapeRow filter={filter} onChange={onChange} />;
    case "color":
      return <ColorRow filter={filter} onChange={onChange} />;
    case "tags":
      return (
        <TagsRow
          filter={filter}
          onChange={onChange}
          tags={tags}
          tagsLoading={tagsLoading}
        />
      );
  }
}
