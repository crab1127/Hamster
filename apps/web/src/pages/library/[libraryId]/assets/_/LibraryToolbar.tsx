import { translate } from "@/i18n";
/**
 * 素材库操作条：排序菜单 + 视图切换 + 布局面板 + 右侧信息面板开关。
 * 从 LibraryView 抽出的纯展示组件，状态由上层（搜索 store / UI store）传入与回写。
 */

import { useState } from "react"
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Columns3,
  LayoutGrid,
  List,
  PanelRight,
  Rows3,
  type LucideIcon,
} from "lucide-react"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@hdm/ui/components/popover"
import type { SortField, SortOrder } from "@/api/types"
import type { LibraryViewMode } from "./search/filters"

/** 后端 `SortField` 支持的全部排序字段（与服务端白名单一致）。 */
const SORT_FIELD_OPTIONS: ReadonlyArray<{ value: SortField; label: string }> = [
  { value: "file_name", label: translate("名称") },
  { value: "created_at", label: translate("导入日期") },
  { value: "file_size", label: translate("大小") },
  { value: "duration_ms", label: translate("时长") },
]

const ORDER_OPTIONS: ReadonlyArray<{ value: SortOrder; label: string }> = [
  { value: "asc", label: translate("递增") },
  { value: "desc", label: translate("递减") },
]

const VIEW_OPTIONS: ReadonlyArray<{
  value: LibraryViewMode
  label: string
  hint: string
  icon: LucideIcon
}> = [
  { value: "grid", label: translate("图标"), hint: translate("图标网格视图"), icon: LayoutGrid },
  { value: "list", label: translate("列表"), hint: translate("列表视图"), icon: List },
  {
    value: "justified",
    label: translate("自适应"),
    hint: translate("自适应视图（行高固定，宽度按原图比例）"),
    icon: Rows3,
  },
  { value: "masonry", label: translate("瀑布流"), hint: translate("瀑布流视图"), icon: Columns3 },
]

const triggerClass =
  "flex h-8 items-center rounded-lg border border-border/70 bg-muted/60 text-xs text-foreground/85 transition-colors hover:bg-muted"

interface LibraryToolbarProps {
  view: LibraryViewMode
  sort: SortField
  order: SortOrder
  onViewChange: (view: LibraryViewMode) => void
  onSortChange: (sort: SortField, order: SortOrder) => void
  /** 语义检索结果固定按相似度排序，此时用提示徽标替换排序菜单。 */
  semanticRanked?: boolean
  inspectorOpen: boolean
  onToggleInspector: () => void
}

export function LibraryToolbar({
  view,
  sort,
  order,
  onViewChange,
  onSortChange,
  semanticRanked = false,
  inspectorOpen,
  onToggleInspector,
}: LibraryToolbarProps) {
  const [sortOpen, setSortOpen] = useState(false)
  const [layoutOpen, setLayoutOpen] = useState(false)

  const sortLabel =
    SORT_FIELD_OPTIONS.find((option) => option.value === sort)?.label ?? sort

  return (
    <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
      {semanticRanked ? (
        <span
          title={translate("语义检索按相似度排序，排序方式对结果无效")}
          className="flex h-8 shrink-0 items-center rounded-lg border border-border/70 bg-muted/60 px-2.5 text-xs text-muted-foreground"
        >
          {" "}{translate("按相似度")}{" "}</span>
      ) : (
        <Popover open={sortOpen} onOpenChange={setSortOpen}>
          <PopoverTrigger
            aria-label={translate("排序方式")}
            title={translate("排序方式")}
            className={triggerClass + " gap-1.5 px-2.5"}
          >
            {/* <ArrowUpDown
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            /> */}
            <span className="max-w-[5rem] truncate">{sortLabel}</span>
            {order === "asc" ? (
              <ArrowUp
                className="size-3 shrink-0 text-muted-foreground"
                aria-hidden
              />
            ) : (
              <ArrowDown
                className="size-3 shrink-0 text-muted-foreground"
                aria-hidden
              />
            )}
            {/* <ChevronDown
              className={
                "size-3 shrink-0 text-muted-foreground transition-transform " +
                (sortOpen ? "rotate-180" : "")
              }
              aria-hidden
            /> */}
          </PopoverTrigger>
          <PopoverContent align="end" className="w-48 gap-0 p-1.5">
            <p className="px-2 pt-1 pb-1 text-[11px] font-semibold text-muted-foreground">
              {" "}{translate("排序方式")}{" "}</p>
            {SORT_FIELD_OPTIONS.map((option) => {
              const active = option.value === sort
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onSortChange(option.value, order)
                    setSortOpen(false)
                  }}
                  className={
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted " +
                    (active
                      ? "font-medium text-foreground"
                      : "text-foreground/85")
                  }
                >
                  <Check
                    className={
                      "size-3.5 shrink-0 " +
                      (active ? "opacity-100" : "opacity-0")
                    }
                    aria-hidden
                  />
                  {option.label}
                </button>
              )
            })}
            <div className="my-1 h-px bg-border" />
            <p className="px-2 pt-1 pb-1 text-[11px] font-semibold text-muted-foreground">
              {" "}{translate("顺序")}{" "}</p>
            {ORDER_OPTIONS.map((option) => {
              const active = option.value === order
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onSortChange(sort, option.value)
                    setSortOpen(false)
                  }}
                  className={
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted " +
                    (active
                      ? "font-medium text-foreground"
                      : "text-foreground/85")
                  }
                >
                  <Check
                    className={
                      "size-3.5 shrink-0 " +
                      (active ? "opacity-100" : "opacity-0")
                    }
                    aria-hidden
                  />
                  {option.label}
                </button>
              )
            })}
          </PopoverContent>
        </Popover>
      )}

      <div
        className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/60 p-0.5"
        role="group"
        aria-label={translate("视图模式")}
      >
        {VIEW_OPTIONS.map((option) => {
          const Icon = option.icon
          const active = view === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-label={option.hint}
              aria-pressed={active}
              title={option.hint}
              onClick={() => onViewChange(option.value)}
              className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                active
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="size-3.5" aria-hidden />
            </button>
          )
        })}
        <Popover open={layoutOpen} onOpenChange={setLayoutOpen}>
          <PopoverTrigger
            aria-label={translate("布局选项")}
            title={translate("布局")}
            className={`flex size-7 items-center justify-center rounded-md transition-colors ${
              layoutOpen
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ChevronDown className="size-3.5" aria-hidden />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 gap-0 p-0">
            <div className="border-b border-border px-3 py-2.5 text-[13px] font-medium">
              {" "}{translate("布局")}{" "}</div>
            <div className="p-2.5">
              <div className="grid grid-cols-4 gap-1 rounded-lg bg-muted/60 p-1">
                {VIEW_OPTIONS.map((option) => {
                  const Icon = option.icon
                  const active = view === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      title={option.hint}
                      onClick={() => {
                        onViewChange(option.value)
                        setLayoutOpen(false)
                      }}
                      className={
                        "flex flex-col items-center gap-1 rounded-md px-1.5 py-2 text-[11px] transition-colors " +
                        (active
                          ? "bg-card font-medium text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground")
                      }
                    >
                      <Icon className="size-4" aria-hidden />
                      {option.label}
                    </button>
                  )
                })}
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <button
        type="button"
        aria-label={inspectorOpen ? translate("隐藏信息面板") : translate("显示信息面板")}
        aria-pressed={inspectorOpen}
        title={inspectorOpen ? translate("隐藏信息面板") : translate("显示信息面板")}
        onClick={onToggleInspector}
        className={
          "flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors " +
          (inspectorOpen
            ? "border-border/70 bg-muted text-foreground"
            : "hover:bg-muted")
        }
      >
        <PanelRight className="size-4" aria-hidden />
      </button>
    </div>
  )
}
