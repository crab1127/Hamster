import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown, X } from "lucide-react"
import {
  DEFAULT_SEMANTIC_ENGINE,
  SEMANTIC_ENGINES,
  type KeywordField,
  type LibraryFilter,
} from "./filters"
import type { SemanticEngine } from "@/api/types"

/** 合条前置下拉：关键词字段 + 语义引擎，统一成一个 mode。 */
export type SearchMode =
  | { type: "keyword"; field: KeywordField }
  | { type: "semantic"; engine: SemanticEngine }

export const KEYWORD_FIELD_OPTIONS: ReadonlyArray<{
  field: KeywordField
  label: string
  placeholder: string
}> = [
  { field: "all", label: "全部", placeholder: "搜索当前范围" },
  { field: "name", label: "文件名", placeholder: "搜索文件名" },
  { field: "description", label: "描述", placeholder: "搜索描述" },
  { field: "tags", label: "标签", placeholder: "搜索标签" },
]

const SEMANTIC_PLACEHOLDERS: Record<SemanticEngine, string> = {
  clip: "语义搜索：描述画面内容，回车搜索",
  text: "描述语义：搜素材描述里的说法，如「年轻女性」",
  subtitle: "台词语义：用自然语言搜字幕内容",
}

export function searchModeLabel(mode: SearchMode): string {
  if (mode.type === "semantic") {
    const engine = SEMANTIC_ENGINES.find((item) => item.value === mode.engine)
    return engine ? `语义·${engine.label}` : "语义"
  }
  return (
    KEYWORD_FIELD_OPTIONS.find((item) => item.field === mode.field)?.label ??
    "全部"
  )
}

export function searchModePlaceholder(mode: SearchMode): string {
  if (mode.type === "semantic") {
    return SEMANTIC_PLACEHOLDERS[mode.engine]
  }
  return (
    KEYWORD_FIELD_OPTIONS.find((item) => item.field === mode.field)
      ?.placeholder ?? "搜索当前范围"
  )
}

/** 从筛选状态还原下拉选中项：语义看 engine，关键词看 `filter.field`。 */
export function modeFromFilter(filter: LibraryFilter): SearchMode {
  if (filter.semantic) {
    return {
      type: "semantic",
      engine: filter.engine || DEFAULT_SEMANTIC_ENGINE,
    }
  }
  return { type: "keyword", field: filter.field }
}

/** 选中下拉项时写回筛选 patch：关键词模式把字段一起写进 filter，语义模式只切引擎。 */
export function filterPatchForMode(mode: SearchMode): Partial<LibraryFilter> {
  if (mode.type === "semantic") {
    return {
      semantic: true,
      engine: mode.engine,
      similarTo: "",
    }
  }
  return {
    semantic: false,
    engine: DEFAULT_SEMANTIC_ENGINE,
    field: mode.field,
    similarTo: "",
  }
}

function sameMode(a: SearchMode, b: SearchMode): boolean {
  if (a.type !== b.type) return false
  if (a.type === "semantic" && b.type === "semantic")
    return a.engine === b.engine
  if (a.type === "keyword" && b.type === "keyword") return a.field === b.field
  return false
}

interface SearchBarProps {
  value: string
  onChange: (value: string) => void
  mode: SearchMode
  onModeChange: (mode: SearchMode) => void
  className?: string
  /** 右侧操作区：预设书签、筛选图标等。 */
  trailing?: ReactNode
}

const DEBOUNCE_MS = 300

/**
 * 素材搜索合条：前置模式下拉（关键词字段 / 语义引擎）+ 输入 + 右侧操作槽。
 * 关键词字段随 query 一起下发到服务端做 FTS 列过滤；语义选项切换 `semantic` + `engine`。
 */
export function SearchBar({
  value,
  onChange,
  mode,
  onModeChange,
  className,
  trailing,
}: SearchBarProps) {
  const [text, setText] = useState(value)
  const [menuOpen, setMenuOpen] = useState(false)
  const timerRef = useRef<number | null>(null)
  const emittedRef = useRef(value)
  const onChangeRef = useRef(onChange)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const resolvedPlaceholder = searchModePlaceholder(mode)
  const triggerLabel = searchModeLabel(mode)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (value !== emittedRef.current) {
      emittedRef.current = value
      setText(value)
    }
  }, [value])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener("mousedown", onPointerDown)
    return () => document.removeEventListener("mousedown", onPointerDown)
  }, [menuOpen])

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }
    timerRef.current = null
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const commit = useCallback(
    (next: string) => {
      clearTimer()
      const trimmed = next.trim()
      if (trimmed === emittedRef.current) {
        return
      }
      emittedRef.current = trimmed
      onChangeRef.current(trimmed)
    },
    [clearTimer]
  )

  const handleChange = useCallback(
    (next: string) => {
      setText(next)
      clearTimer()
      timerRef.current = window.setTimeout(() => commit(next), DEBOUNCE_MS)
    },
    [clearTimer, commit]
  )

  const pickMode = (next: SearchMode) => {
    onModeChange(next)
    setMenuOpen(false)
  }

  return (
    <div
      className={
        "flex h-7 w-full min-w-0 items-center rounded-full bg-input/30 focus-within:bg-input/50 hover:bg-input/50 " +
        (className ?? "")
      }
    >
      <div ref={menuRef} className="relative shrink-0">
        <button
          type="button"
          aria-label="搜索模式"
          aria-expanded={menuOpen}
          aria-haspopup="listbox"
          title="关键词字段或语义引擎"
          onClick={() => setMenuOpen((open) => !open)}
          className="flex h-7 items-center gap-1 rounded-l-full px-2.5 text-[12px] text-foreground/90 transition-colors hover:bg-muted/50"
        >
          <span className="max-w-[5.5rem] truncate">{triggerLabel}</span>
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </button>
        {menuOpen && (
          <div
            role="listbox"
            aria-label="搜索模式"
            className="absolute top-[calc(100%+4px)] left-0 z-50 min-w-[11rem] overflow-hidden rounded-lg border border-border bg-popover py-1 text-[12px] shadow-md"
          >
            <p className="px-3 py-1 text-[10px] font-medium tracking-wide text-muted-foreground">
              关键词
            </p>
            {KEYWORD_FIELD_OPTIONS.map((option) => {
              const next: SearchMode = { type: "keyword", field: option.field }
              const active = sameMode(mode, next)
              return (
                <button
                  key={option.field}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => pickMode(next)}
                  className={
                    "flex w-full items-center px-3 py-1.5 text-left transition-colors hover:bg-muted/70 " +
                    (active
                      ? "bg-muted/50 font-medium text-foreground"
                      : "text-foreground/90")
                  }
                >
                  {option.label}
                </button>
              )
            })}
            <div className="my-1 border-t border-border" />
            <p className="px-3 py-1 text-[10px] font-medium tracking-wide text-muted-foreground">
              语义搜索
            </p>
            {SEMANTIC_ENGINES.map((option) => {
              const next: SearchMode = {
                type: "semantic",
                engine: option.value,
              }
              const active = sameMode(mode, next)
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  title={option.hint}
                  onClick={() => pickMode(next)}
                  className={
                    "flex w-full flex-col items-start gap-0.5 px-3 py-1.5 text-left transition-colors hover:bg-muted/70 " +
                    (active
                      ? "bg-muted/50 text-foreground"
                      : "text-foreground/90")
                  }
                >
                  <span className={active ? "font-medium" : undefined}>
                    语义 · {option.label}
                  </span>
                  <span className="text-[10px] leading-3.5 text-muted-foreground">
                    {option.hint}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      <span aria-hidden className="h-4 w-px shrink-0 bg-border" />

      <input
        type="search"
        value={text}
        placeholder={resolvedPlaceholder}
        aria-label="搜索素材"
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            commit(text)
          }
        }}
        className="h-7 min-w-0 flex-1 appearance-none border-0 bg-transparent px-3 text-xs outline-none placeholder:text-muted-foreground/70 [&::-webkit-search-cancel-button]:hidden"
      />

      {text && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => {
            setText("")
            commit("")
          }}
          className="mr-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}

      {trailing && (
        <div className="mr-1 flex shrink-0 items-center gap-0.5 border-l border-border pl-1">
          {trailing}
        </div>
      )}
    </div>
  )
}

/** 关键词字段的类型别名，供旧引用从 filters 统一导入。 */
export type { KeywordField }
