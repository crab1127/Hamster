import { translate } from "@/i18n";
/**
 * 素材模块顶栏搜索框：一个输入框 + 框内条件 chips + 点击聚焦展开的筛选浮层。
 *
 * - 输入即筛（300ms 防抖），Enter 立即提交；
 * - 已生效条件直接以 chip 显示在框内，可点击移除；
 * - 浮层里可切换搜索方式，并按条件分组下拉编辑（类型/格式/评分/形状/尺寸/时长/
 *   日期/状态/来源/颜色/标签），每个分组都支持「排除」；搜索始终限定在当前菜单范围内；
 * - 搜索预设从右侧书签进入（trailing 槽由外部传入）。
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, Search, X } from "lucide-react";
import type { TagDTO } from "@/api/types";
import {
  FILTER_GROUPS,
  FLAT_FILTER_GROUPS,
  type FilterGroup,
  type LibraryFilter,
  type SearchMode,
} from "./filters";
import {
  FILTER_GROUP_LABELS,
  buildFilterChips,
  clearConditionPatch,
  isGroupExcluded,
  type ActiveFilterChip,
} from "./filterChips";
import { FilterEditorPanel } from "./FilterEditors";
import { FilterRow, FlatFilterRow, FlatPill } from "./FlatFilters";
import { cn } from "cn";

const FLAT_GROUP_SET = new Set<string>(FLAT_FILTER_GROUPS);

/** 保留下拉的筛选分组：区间 / 日期 / 自由输入，或后缀名面板（从类型行进入）。 */
const DROPDOWN_FILTER_GROUPS = FILTER_GROUPS.filter(
  (group) => group !== "extensions" && !FLAT_GROUP_SET.has(group),
);

interface SearchBoxProps {
  filter: LibraryFilter;
  onChange: (patch: Partial<LibraryFilter>) => void;
  tags: TagDTO[];
  tagsLoading?: boolean;
  /** 右侧操作槽（搜索预设书签）。点击后自动收起筛选浮层。 */
  trailing?: ReactNode;
  className?: string;
}

type PanelState = FilterGroup | null;

const DEBOUNCE_MS = 300;

function OverlayLabel({ children }: { children: ReactNode }) {
  return <p className="text-[11px] font-semibold text-foreground/80">{children}</p>;
}

export function SearchBox({
  filter,
  onChange,
  tags,
  tagsLoading,
  trailing,
  className,
}: SearchBoxProps) {
  const [text, setText] = useState(filter.query);
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<PanelState>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const chipsScrollRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const emittedRef = useRef(filter.query);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  // 外部（预设应用 / 重置 / 前进后退）改了关键词时同步回输入框，并作废未触发的防抖提交。
  useEffect(() => {
    if (filter.query !== emittedRef.current) {
      clearTimer();
      emittedRef.current = filter.query;
      setText(filter.query);
    }
  }, [clearTimer, filter.query]);

  const commitQuery = useCallback(
    (next: string) => {
      clearTimer();
      const trimmed = next.trim();
      if (trimmed === emittedRef.current) {
        return;
      }
      emittedRef.current = trimmed;
      onChangeRef.current({ query: trimmed, similarTo: "" });
    },
    [clearTimer],
  );

  const handleTextChange = useCallback(
    (next: string) => {
      setText(next);
      clearTimer();
      timerRef.current = window.setTimeout(() => commitQuery(next), DEBOUNCE_MS);
    },
    [clearTimer, commitQuery],
  );

  const closeOverlay = useCallback(() => {
    setOpen(false);
    setPanel(null);
  }, []);

  // 点浮层与搜索框之外：收起。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        closeOverlay();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [closeOverlay, open]);

  // Esc：先收当前编辑面板，再收浮层；捕获阶段拦截，避免同时清空列表选中。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (panel) {
        setPanel(null);
      } else {
        setOpen(false);
        inputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, panel]);

  const chips = useMemo(() => buildFilterChips(filter), [filter]);

  // 条件 chip 区横向滚动：竖向滚轮转成横向滚动（原生 wheel 监听才能 preventDefault）。
  useEffect(() => {
    const el = chipsScrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaY === 0 || el.scrollWidth <= el.clientWidth) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [chips.length]);

  const hasConditionChips = chips.length > 0;

  const searchModes: ReadonlyArray<{
    value: SearchMode;
    label: string;
    hint: string;
  }> = [
    { value: "smart", label: translate("智能搜索"), hint: translate("同时搜标题和描述，没找到再按意思匹配") },
    { value: "subtitle", label: translate("字幕 RAG"), hint: translate("按字幕台词向量搜索") },
  ];

  const togglePanel = (next: FilterGroup) => {
    setPanel((current) => (current === next ? null : next));
  };

  const removeChip = (chip: ActiveFilterChip) => {
    onChange(chip.clear);
    if (chip.group && chip.group !== "tags" && panel === chip.group) {
      setPanel(null);
    }
  };

  const renderOverlayChip = (chip: ActiveFilterChip) => {
    const isOpen = chip.group != null && panel === chip.group;
    return (
      <div
        key={chip.key}
        className={
          "flex h-7 items-center gap-1 rounded-lg pl-2.5 pr-1 text-xs transition-colors " +
          (chip.excluded
            ? "bg-destructive/10 text-destructive ring-1 ring-destructive/30"
            : isOpen
              ? "bg-muted ring-1 ring-ring/60"
              : "bg-muted/70")
        }
      >
        {chip.group ? (
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => togglePanel(chip.group as FilterGroup)}
            className="flex min-w-0 items-center gap-1.5 text-current transition-opacity hover:opacity-80"
          >
            {chip.swatch && (
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full border border-border"
                style={{ backgroundColor: chip.swatch }}
              />
            )}
            <span className="max-w-[11rem] truncate">{chip.label}</span>
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-current">
            <span className="max-w-[11rem] truncate">{chip.label}</span>
          </span>
        )}
        <button
          type="button"
          aria-label={translate("移除筛选：{{p0}}", { p0: chip.label })}
          onClick={() => removeChip(chip)}
          className="flex size-5 shrink-0 items-center justify-center rounded-md text-current opacity-70 transition-colors hover:bg-background/70 hover:opacity-100"
        >
          <X className="size-3" aria-hidden />
        </button>
      </div>
    );
  };

  const renderGroupTrigger = (group: FilterGroup) => {
    const isOpen = panel === group;
    const activeChips = chips.filter((chip) => chip.group === group);
    const active = activeChips.length > 0;
    const excluded = active && isGroupExcluded(filter, group);
    return (
      <button
        key={group}
        type="button"
        aria-expanded={isOpen}
        title={active ? activeChips.map((chip) => chip.label).join("；") : undefined}
        onClick={() => togglePanel(group)}
        className={
          "flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors " +
          (isOpen
            ? "border-ring bg-muted/50 text-foreground"
            : excluded
              ? "border-destructive/50 bg-destructive/5 text-destructive"
              : active
                ? "border-primary/60 bg-primary/5 text-foreground"
                : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground")
        }
      >
        {FILTER_GROUP_LABELS[group]}
        {active && <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden />}
        <ChevronDown
          className={
            "size-3 transition-transform " + (isOpen ? "rotate-180" : "")
          }
          aria-hidden
        />
      </button>
    );
  };

  return (
    <div ref={rootRef} className={"relative w-full " + (className ?? "")}>
      <div
        onMouseDown={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("button") || target.closest("input")) return;
          event.preventDefault();
          inputRef.current?.focus();
          setOpen(true);
        }}
        className={cn("flex h-7 w-full items-center gap-1 rounded-full" , 
          "bg-input/60 pl-2.5 pr-1 ",
          "focus-within:bg-card/90 hover:bg-card/90")}
      >
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />

        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {chips.length > 0 && (
            // 已选条件最多占搜索框一半宽度，超出裁切（悬停看完整列表），保证输入区始终可用。
            <div
              ref={chipsScrollRef}
              title={chips.map((chip) => chip.label).join("；")}
              className="flex max-w-[50%] min-w-0 shrink items-center gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {chips.map((chip) => (
                <span
                  key={chip.key}
                  className={
                    "flex h-5 max-w-[8.5rem] shrink-0 items-center gap-1 rounded-full pl-2 pr-0.5 text-[11px] " +
                    (chip.excluded
                      ? "bg-destructive/10 text-destructive"
                      : "bg-muted text-foreground/85")
                  }
                >
                  {chip.swatch && (
                    <span
                      aria-hidden
                      className="size-2 shrink-0 rounded-full border border-border"
                      style={{ backgroundColor: chip.swatch }}
                    />
                  )}
                  <span className="truncate">{chip.shortLabel}</span>
                  <button
                    type="button"
                    aria-label={translate("移除筛选：{{p0}}", { p0: chip.label })}
                    onClick={() => removeChip(chip)}
                    className="flex size-3.5 shrink-0 items-center justify-center rounded-full text-current opacity-70 transition-colors hover:bg-background hover:opacity-100"
                  >
                    <X className="size-2.5" aria-hidden />
                  </button>
                </span>
              ))}
            </div>
          )}

          <input
            ref={inputRef}
            type="search"
            value={text}
            placeholder={
              filter.searchMode === "subtitle"
                ? translate("描述台词或字幕内容，回车搜索")
                : translate("搜索文件名，没找到会自动按语义匹配…")
            }
            aria-label={translate("搜索素材")}
            onChange={(event) => handleTextChange(event.target.value)}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitQuery(text);
              }
              if (event.key === "ArrowDown" && event.altKey) {
                event.preventDefault();
                setOpen(true);
              }
            }}
            className="h-7 min-w-[4.5rem] flex-1 appearance-none border-0 bg-transparent px-1 text-xs outline-none placeholder:text-muted-foreground/70 [&::-webkit-search-cancel-button]:hidden"
          />
        </div>

        {text && (
          <button
            type="button"
            aria-label={translate("清空搜索")}
            onClick={() => {
              setText("");
              commitQuery("");
              inputRef.current?.focus();
            }}
            className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}

        {trailing && (
          <div className="flex shrink-0 items-center" onClickCapture={() => closeOverlay()}>
            {trailing}
          </div>
        )}
      </div>

      {open && (
        <div className="absolute inset-x-0 top-[calc(100%+6px)] z-50 max-h-[calc(100vh-72px)] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-xs shadow-lg">
          <FilterRow label={translate("搜索方式")}>
            {searchModes.map((mode) => (
              <FlatPill
                key={mode.value}
                title={mode.hint}
                active={filter.searchMode === mode.value}
                onClick={() => onChange({ searchMode: mode.value, similarTo: "" })}
              >
                {mode.label}
              </FlatPill>
            ))}
          </FilterRow>

          <div className="mt-3 flex flex-col gap-1.5 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-2">
              <OverlayLabel>{translate("筛选条件")}</OverlayLabel>
              {hasConditionChips && (
                <button
                  type="button"
                  onClick={() => {
                    onChange(clearConditionPatch());
                    setPanel(null);
                  }}
                  className="text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {" "}{translate("清除筛选")}{" "}</button>
              )}
            </div>

            {FLAT_FILTER_GROUPS.map((group) => (
              <Fragment key={group}>
                <FlatFilterRow
                  group={group}
                  filter={filter}
                  onChange={onChange}
                  tags={tags}
                  tagsLoading={tagsLoading}
                  extensionsOpen={panel === "extensions"}
                  onToggleExtensions={() => togglePanel("extensions")}
                />
                {group === "kinds" && panel === "extensions" && (
                  <FilterEditorPanel
                    group="extensions"
                    filter={filter}
                    onChange={onChange}
                    tags={tags}
                    tagsLoading={tagsLoading}
                    onClose={() => setPanel(null)}
                  />
                )}
              </Fragment>
            ))}

            {chips.filter((chip) => !chip.group).length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {chips.filter((chip) => !chip.group).map(renderOverlayChip)}
              </div>
            )}

            <div className="mt-1 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
              {DROPDOWN_FILTER_GROUPS.map(renderGroupTrigger)}
            </div>

            {panel && panel !== "extensions" && (
              <FilterEditorPanel
                group={panel}
                filter={filter}
                onChange={onChange}
                tags={tags}
                tagsLoading={tagsLoading}
                onClose={() => setPanel(null)}
              />
            )}
          </div>

          <div className="mt-3 flex items-center justify-end text-[11px] text-muted-foreground/80">
            {" "}{translate("按 Alt+↓ 打开选项 · Enter 搜索 · Esc 关闭")}{" "}</div>
        </div>
      )}
    </div>
  );
}
