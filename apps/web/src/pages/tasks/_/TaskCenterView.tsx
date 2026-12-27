import { translate } from "@/i18n";
import { useMemo, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import {
  Box,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Search,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@hdm/ui/components/button"
import { Progress } from "@hdm/ui/components/progress"
import { ScrollArea } from "@hdm/ui/components/scroll-area"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@hdm/ui/components/context-menu"
import type { TaskItemDTO, TaskSource } from "@/api/types"
import { describeError } from "@/lib/errors"
import { formatBytes, formatDuration } from "@/lib/format"
import {
  formatRecordingDuration,
  isLiveRecording,
  isLiveTask,
  liveDurationMs,
  useSecondTicker,
} from "@/lib/liveTaskDisplay"
import { openPath, revealPath } from "@/lib/desktop"
import { useTaskActions, useTasks } from "./useTasks"

const EMPTY_ITEMS: TaskItemDTO[] = []

type StatusFilter = "all" | "running" | "waiting" | "failed" | "completed"
type SourceFilter = "all" | TaskSource
type SortKey = "updated" | "progress" | "name" | "speed"

const SOURCE_ICON: Partial<Record<TaskSource, LucideIcon>> = {
  download: Download,
  model: Box,
  tool: Wrench,
}

const SOURCE_LABEL: Partial<Record<TaskSource, string>> = {
  download: translate("下载"),
  model: translate("模型"),
  tool: translate("工具"),
}

function phaseLabel(item: TaskItemDTO): string {
  const percent =
    typeof item.progress === "number" ? Math.round(item.progress * 100) : null
  const show = percent !== null && percent > 0
  const live = isLiveTask(item)
  switch (item.phase) {
    case "queued":
      return translate("排队中")
    case "preparing":
      return translate("准备中")
    case "downloading":
      if (live) return translate("录制中")
      return show ? translate("下载中 {{p0}}%", { p0: percent }) : translate("下载中")
    case "paused":
      if (live) return translate("已暂停")
      return show ? translate("已暂停 {{p0}}%", { p0: percent }) : translate("已暂停")
    case "verifying":
      return translate("校验中")
    case "extracting":
      return translate("解压中")
    case "failed":
      return translate("失败")
    case "completed":
      return translate("已完成")
    case "cancelled":
      return translate("已取消")
    default:
      if (item.state === "running")
        return show ? translate("进行中 {{p0}}%", { p0: percent }) : translate("进行中")
      if (item.state === "waiting") return translate("排队中")
      if (item.state === "failed") return translate("失败")
      if (item.state === "completed") return translate("已完成")
      return item.state
  }
}

function phaseClass(item: TaskItemDTO): string {
  if (item.phase === "paused") return "text-amber-600"
  if (item.state === "failed") return "text-destructive"
  if (item.state === "completed") return "text-emerald-600"
  if (item.state === "running") return "text-primary"
  return "text-muted-foreground"
}

function formatEta(seconds?: number | null): string | undefined {
  if (seconds == null || seconds <= 0) return undefined
  if (seconds >= 3600) {
    return translate("{{p0}} 时 {{p1}} 分", { p0: Math.floor(seconds / 3600), p1: Math.floor((seconds % 3600) / 60) })
  }
  if (seconds >= 60) {
    return translate("{{p0}} 分 {{p1}} 秒", { p0: Math.floor(seconds / 60), p1: seconds % 60 })
  }
  return translate("{{p0}} 秒", { p0: seconds })
}

/** 把服务端引擎代码转成当前语言的名称；旧服务端没有 `engine_code` 时回退到 `engine` 标签。 */
function engineName(item: TaskItemDTO): string | undefined {
  switch (item.engine_code) {
    case "aria2":
      return translate("直链")
    case "http":
      return "HTTP"
    case "gallerydl":
      return translate("图集")
    case "ytdlp":
      return "yt-dlp"
    case "ffmpeg":
      return translate("直播")
    case null:
    case undefined:
      return item.engine ?? undefined
    default:
      return item.engine_code
  }
}

function metaLine(
  item: TaskItemDTO,
  now: number,
  dataUpdatedAt?: number
): string {
  if (isLiveTask(item)) {
    const parts: string[] = [translate("直播")]
    if (item.subtitle) parts.push(item.subtitle)
    const duration = liveDurationMs({
      durationMs: item.duration_ms,
      startedAt: item.started_at,
      recording: isLiveRecording(item),
      now,
      dataUpdatedAt,
    })
    if (duration != null || isLiveRecording(item)) {
      parts.push(formatRecordingDuration(duration))
    } else {
      const done = formatDuration(item.duration_ms ?? undefined)
      if (done) parts.push(done)
    }
    if ((item.bytes_downloaded ?? 0) > 0) {
      parts.push(formatBytes(item.bytes_downloaded ?? 0))
    }
    if (item.phase === "downloading" && item.speed_bps) {
      parts.push(`${formatBytes(item.speed_bps)}/s`)
    }
    return parts.filter(Boolean).join(" · ") || "—"
  }

  const parts: string[] = []
  const engine = engineName(item)
  if (engine) parts.push(engine)
  if (item.subtitle) parts.push(item.subtitle)
  if (item.quality) parts.push(item.quality)
  const duration = formatDuration(item.duration_ms ?? undefined)
  if (duration) parts.push(duration)

  if (item.engine_code === "gallerydl" && (item.bytes_total ?? 0) > 0) {
    parts.push(translate("{{p0}}/{{p1}} 个", { p0: item.bytes_downloaded ?? 0, p1: item.bytes_total }))
  } else if ((item.bytes_total ?? 0) > 0) {
    parts.push(
      `${formatBytes(item.bytes_downloaded ?? 0)} / ${formatBytes(item.bytes_total ?? 0)}`
    )
  }

  if (item.phase === "downloading" && item.speed_bps) {
    parts.push(`${formatBytes(item.speed_bps)}/s`)
    const eta = formatEta(item.eta_seconds)
    if (eta) parts.push(translate("剩 {{p0}}", { p0: eta }))
  }

  return parts.filter(Boolean).join(" · ") || "—"
}

function showProgress(item: TaskItemDTO): boolean {
  if (isLiveTask(item)) return false
  return (
    item.state === "running" ||
    item.phase === "paused" ||
    (item.state === "failed" && (item.progress ?? 0) > 0)
  )
}

function progressIndeterminate(item: TaskItemDTO): boolean {
  return (
    item.phase === "preparing" ||
    ((item.bytes_total ?? 0) === 0 && item.phase === "downloading")
  )
}

/** 列表已返回复合 id（`download:…`），直接当 React key / 多选键用。 */
function itemKey(item: TaskItemDTO): string {
  return item.id
}

function matchesFilter(
  item: TaskItemDTO,
  status: StatusFilter,
  source: SourceFilter,
  query: string
): boolean {
  if (source !== "all" && item.source !== source) return false
  if (status === "running" && item.state !== "running") return false
  if (status === "waiting" && item.state !== "waiting") return false
  if (status === "failed" && item.state !== "failed") return false
  if (status === "completed" && item.state !== "completed") return false
  if (query) {
    const hay = [
      item.title,
      item.subtitle,
      item.url,
      item.detail,
      item.error,
      item.engine,
      item.engine_code,
    ]
      .filter(Boolean)
      .join("\n")
      .toLowerCase()
    if (!hay.includes(query)) return false
  }
  return true
}

function sortItems(items: TaskItemDTO[], sort: SortKey): TaskItemDTO[] {
  const copy = [...items]
  copy.sort((a, b) => {
    if (sort === "name") return a.title.localeCompare(b.title, "zh")
    if (sort === "progress") return (b.progress ?? 0) - (a.progress ?? 0)
    if (sort === "speed") return (b.speed_bps ?? 0) - (a.speed_bps ?? 0)
    // updated: finished_at / 保持服务端大致顺序，失败优先已在服务端
    return 0
  })
  return copy
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors " +
        (active
          ? "bg-foreground text-background"
          : "text-muted-foreground hover:bg-muted/80 hover:text-foreground")
      }
    >
      {children}
    </button>
  )
}

function TaskRow({
  item,
  selected,
  busy,
  now,
  dataUpdatedAt,
  onToggle,
  onPause,
  onResume,
  onCancel,
  onRemove,
  onOpenAsset,
  onOpenUrl,
  onReveal,
  onCopy,
}: {
  item: TaskItemDTO
  selected: boolean
  busy: boolean
  now: number
  dataUpdatedAt?: number
  onToggle: () => void
  onPause: () => void
  onResume: () => void
  onCancel: () => void
  onRemove: () => void
  onOpenAsset: () => void
  onOpenUrl: () => void
  onReveal: () => void
  onCopy: (text: string) => void
}) {
  const Icon = SOURCE_ICON[item.source] ?? Download
  const live = isLiveTask(item)
  const kind = live ? translate("直播") : (SOURCE_LABEL[item.source] ?? item.source)
  const percent =
    typeof item.progress === "number"
      ? Math.min(100, Math.max(0, Math.round(item.progress * 100)))
      : 0
  const indeterminate = progressIndeterminate(item)

  return (
    <ContextMenu>
      <ContextMenuTrigger className="block w-full outline-none">
        <div
          className={
            "group flex items-start gap-3.5 rounded-2xl px-3 py-3.5 transition-colors " +
            (selected ? "bg-muted/70" : "hover:bg-muted/40")
          }
        >
          <input
            type="checkbox"
            className="mt-3.5 size-3.5 shrink-0 accent-primary"
            checked={selected}
            onChange={onToggle}
            aria-label={translate("选择 {{p0}}", { p0: item.title })}
          />

          <button
            type="button"
            className="relative mt-0.5 size-12 shrink-0 overflow-hidden rounded-xl bg-muted"
            onClick={item.asset_id ? onOpenAsset : onOpenUrl}
            aria-label={translate("打开")}
          >
            {item.thumbnail_url ? (
              <img
                src={item.thumbnail_url}
                alt=""
                className="size-full object-cover"
                loading="lazy"
              />
            ) : (
              <span className="flex size-full items-center justify-center">
                <Icon className="size-5 text-muted-foreground" aria-hidden />
              </span>
            )}
            {item.state === "running" && live && isLiveRecording(item) ? (
              <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-black/55 py-0.5 text-[9px] font-semibold tracking-wide text-white">
                <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
                REC
              </span>
            ) : item.state === "running" ? (
              <span className="absolute inset-0 flex items-center justify-center bg-black/35">
                <Loader2
                  className="size-4 animate-spin text-white"
                  aria-hidden
                />
              </span>
            ) : null}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <button
                type="button"
                className="max-w-full truncate text-left text-sm font-medium tracking-tight hover:underline"
                title={item.title}
                onClick={item.asset_id ? onOpenAsset : onOpenUrl}
              >
                {item.title}
              </button>
              <span className="shrink-0 text-[11px] text-muted-foreground/80">
                {kind}
              </span>
              <span
                className={`shrink-0 text-[11px] font-medium ${phaseClass(item)}`}
              >
                {phaseLabel(item)}
              </span>
            </div>

            <p className="mt-1 truncate text-[12px] text-muted-foreground">
              {metaLine(item, now, dataUpdatedAt)}
            </p>

            {showProgress(item) && (
              <div className="mt-2.5 max-w-md">
                {indeterminate ? (
                  <div className="h-1 overflow-hidden rounded-full bg-muted">
                    <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/70" />
                  </div>
                ) : (
                  <Progress className="h-1" value={percent} />
                )}
              </div>
            )}

            {item.error && (
              <p
                className="mt-1.5 line-clamp-1 text-[11px] text-destructive/90"
                title={item.error}
              >
                {item.error}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {item.pausable && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onPause}
              >
                {live ? (
                  <Square className="size-3.5" aria-hidden />
                ) : (
                  <Pause className="size-3.5" aria-hidden />
                )}
                {" "}{live ? translate("停止") : translate("暂停")}{" "}</Button>
            )}
            {item.retryable && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onResume}
              >
                {item.phase === "failed" || item.state === "failed" || live ? (
                  <RotateCcw className="size-3.5" aria-hidden />
                ) : (
                  <Play className="size-3.5" aria-hidden />
                )}
                {live
                  ? translate("重新开始")
                  : item.phase === "failed" || item.state === "failed"
                    ? translate("重试")
                    : translate("继续")}
              </Button>
            )}
            {item.state === "completed" && item.asset_id && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onOpenAsset}
              >
                <ExternalLink className="size-3.5" aria-hidden />
                {" "}{translate("打开")}{" "}</Button>
            )}
            {item.cancelable && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={translate("取消 {{p0}}", { p0: item.title })}
                onClick={onCancel}
              >
                <X className="size-3.5" aria-hidden />
              </Button>
            )}
            {item.removable && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={translate("删除 {{p0}}", { p0: item.title })}
                onClick={onRemove}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
            )}
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-48">
        {item.pausable && (
          <ContextMenuItem disabled={busy} onClick={onPause}>
            {live ? (
              <Square className="size-3.5" aria-hidden />
            ) : (
              <Pause className="size-3.5" aria-hidden />
            )}
            {" "}{live ? translate("停止") : translate("暂停")}{" "}</ContextMenuItem>
        )}
        {item.retryable && (
          <ContextMenuItem disabled={busy} onClick={onResume}>
            {item.state === "failed" || live ? (
              <RotateCcw className="size-3.5" aria-hidden />
            ) : (
              <Play className="size-3.5" aria-hidden />
            )}
            {live
              ? translate("重新开始")
              : item.state === "failed"
                ? translate("重试")
                : translate("继续")}
          </ContextMenuItem>
        )}
        {item.cancelable && (
          <ContextMenuItem disabled={busy} onClick={onCancel}>
            <X className="size-3.5" aria-hidden />
            {" "}{translate("取消")}{" "}</ContextMenuItem>
        )}
        {item.removable && (
          <ContextMenuItem disabled={busy} onClick={onRemove}>
            <Trash2 className="size-3.5" aria-hidden />
            {" "}{translate("删除记录")}{" "}</ContextMenuItem>
        )}
        <ContextMenuSeparator />
        {item.url && (
          <ContextMenuItem onClick={onOpenUrl}>
            <ExternalLink className="size-3.5" aria-hidden />
            {" "}{translate("打开源链接")}{" "}</ContextMenuItem>
        )}
        {item.url && (
          <ContextMenuItem onClick={() => onCopy(item.url!)}>
            <Copy className="size-3.5" aria-hidden />
            {" "}{translate("复制链接")}{" "}</ContextMenuItem>
        )}
        {item.error && (
          <ContextMenuItem onClick={() => onCopy(item.error!)}>
            <Copy className="size-3.5" aria-hidden />
            {" "}{translate("复制错误")}{" "}</ContextMenuItem>
        )}
        {item.asset_id && item.library_id && (
          <ContextMenuItem onClick={onOpenAsset}>
            <ExternalLink className="size-3.5" aria-hidden />
            {" "}{translate("在资源库中显示")}{" "}</ContextMenuItem>
        )}
        {item.file_path && (
          <ContextMenuItem onClick={onReveal}>
            <FolderOpen className="size-3.5" aria-hidden />
            {" "}{translate("打开文件位置")}{" "}</ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/**
 * 任务中心：下载 / 模型 / 工具的完整执行台。
 */
export function TaskCenterView() {
  const query = useTasks()
  const actions = useTaskActions()
  const navigate = useNavigate()

  const [status, setStatus] = useState<StatusFilter>("all")
  const [source, setSource] = useState<SourceFilter>("all")
  const [sort, setSort] = useState<SortKey>("updated")
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const data = query.data
  const items = data?.items ?? EMPTY_ITEMS
  const q = search.trim().toLowerCase()
  const liveRecording = items.some((item) => isLiveRecording(item))
  const now = useSecondTicker(liveRecording)

  const filtered = useMemo(() => {
    const list = items.filter((item) => matchesFilter(item, status, source, q))
    return sortItems(list, sort)
  }, [items, status, source, q, sort])

  const selectedItems = useMemo(
    () => filtered.filter((item) => selected.has(itemKey(item))),
    [filtered, selected]
  )

  const toggle = (item: TaskItemDTO) => {
    const key = itemKey(item)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleAll = () => {
    if (selectedItems.length === filtered.length && filtered.length > 0) {
      setSelected(new Set())
      return
    }
    setSelected(new Set(filtered.map(itemKey)))
  }

  const runMany = async (
    list: TaskItemDTO[],
    fn: (item: TaskItemDTO) => Promise<unknown>
  ) => {
    for (const item of list) {
      try {
        await fn(item)
      } catch {
        // 单个失败不阻断其余；错误由 mutation 汇总
      }
    }
  }

  const pauseAll = () =>
    void runMany(
      items.filter((item) => item.pausable),
      (item) => actions.pause.mutateAsync({ id: item.id })
    )

  const resumeAll = () =>
    void runMany(
      items.filter((item) => item.retryable && item.phase === "paused"),
      (item) => actions.resume.mutateAsync({ id: item.id })
    )

  const clearCompleted = () => {
    if (!window.confirm(translate("清除所有已完成的下载记录？"))) return
    void runMany(
      items.filter((item) => item.state === "completed" && item.removable),
      (item) => actions.remove.mutateAsync({ id: item.id })
    )
  }

  const clearFailed = () => {
    if (!window.confirm(translate("清除所有失败任务记录？"))) return
    void runMany(
      items.filter((item) => item.state === "failed" && item.removable),
      (item) => actions.remove.mutateAsync({ id: item.id })
    )
  }

  const bulkPause = () =>
    void runMany(
      selectedItems.filter((item) => item.pausable),
      (item) => actions.pause.mutateAsync({ id: item.id })
    )
  const bulkResume = () =>
    void runMany(
      selectedItems.filter((item) => item.retryable),
      (item) => actions.resume.mutateAsync({ id: item.id })
    )
  const bulkCancel = () =>
    void runMany(
      selectedItems.filter((item) => item.cancelable),
      (item) => actions.cancel.mutateAsync({ id: item.id })
    )
  const bulkRemove = () => {
    if (
      !window.confirm(
        translate("删除选中的 {{p0}} 条记录？", { p0: selectedItems.filter((i) => i.removable).length })
      )
    ) {
      return
    }
    void runMany(
      selectedItems.filter((item) => item.removable),
      (item) => actions.remove.mutateAsync({ id: item.id })
    ).then(() => setSelected(new Set()))
  }

  const openAsset = (item: TaskItemDTO) => {
    if (item.library_id) {
      navigate(`/library/${encodeURIComponent(item.library_id)}/assets`)
    }
  }

  const openUrl = (item: TaskItemDTO) => {
    if (!item.url) return
    if (/^https?:\/\//i.test(item.url)) {
      window.open(item.url, "_blank", "noopener,noreferrer")
      return
    }
    void openPath(item.url)
  }

  const reveal = (item: TaskItemDTO) => {
    if (item.file_path) {
      void revealPath(item.file_path)
    }
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // 忽略
    }
  }

  const hasActiveDownloads = items.some((item) => item.pausable)
  const hasPaused = items.some((item) => item.phase === "paused")
  const hasCompleted = items.some(
    (item) => item.state === "completed" && item.removable
  )
  const hasFailedRemovable = items.some(
    (item) => item.state === "failed" && item.removable
  )
  const speed =
    data?.total_speed_bps && data.total_speed_bps > 0
      ? `${formatBytes(data.total_speed_bps)}/s`
      : null

  return (
    <main className="relative flex h-full flex-col">
      {/* 筛选 / 搜索 / 轻量操作 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-3 pb-1">
        <div className="flex flex-wrap gap-0.5">
          {(
            [
              ["all", translate("全部")],
              ["running", translate("进行中")],
              ["waiting", translate("排队/暂停")],
              ["failed", translate("失败")],
              ["completed", translate("最近完成")],
            ] as const
          ).map(([id, label]) => (
            <Chip key={id} active={status === id} onClick={() => setStatus(id)}>
              {label}
              {id === "running" && data && data.running > 0
                ? ` ${data.running}`
                : ""}
              {id === "waiting" && data && data.waiting > 0
                ? ` ${data.waiting}`
                : ""}
              {id === "failed" && data && data.failed > 0
                ? ` ${data.failed}`
                : ""}
              {id === "completed" && data && (data.completed ?? 0) > 0
                ? ` ${data.completed}`
                : ""}
            </Chip>
          ))}
        </div>
        {/* <div className="flex flex-wrap gap-0.5">
          {(
            [
              ["all", "全部类型"],
              ["download", "下载"],
              ["model", "模型"],
              ["tool", "工具"],
            ] as const
          ).map(([id, label]) => (
            <Chip
              key={id}
              active={source === id}
              onClick={() => setSource(id as SourceFilter)}
            >
              {label}
            </Chip>
          ))}
        </div> */}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {speed && (
            <span className="mr-1 text-[11px] text-muted-foreground tabular-nums">
              {speed}
            </span>
          )}
          {hasActiveDownloads && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={actions.busy}
              onClick={pauseAll}
            >
              <Pause className="size-3.5" aria-hidden />
              {" "}{translate("全部暂停")}{" "}</Button>
          )}
          {hasPaused && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={actions.busy}
              onClick={resumeAll}
            >
              <Play className="size-3.5" aria-hidden />
              {" "}{translate("全部继续")}{" "}</Button>
          )}
          {status === "completed" && hasCompleted && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={actions.busy}
              onClick={clearCompleted}
            >
              {" "}{translate("清除已完成")}{" "}</Button>
          )}
          {status === "failed" && hasFailedRemovable && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={actions.busy}
              onClick={clearFailed}
            >
              {" "}{translate("清除失败")}{" "}</Button>
          )}
          <label className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={translate("搜索")}
              className="h-8 w-36 rounded-xl bg-muted/50 pr-2.5 pl-8 text-[12px] transition-colors outline-none placeholder:text-muted-foreground/70 focus:bg-muted"
            />
          </label>
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
            className="h-8 rounded-xl bg-muted/50 px-2.5 text-[12px] outline-none"
            aria-label={translate("排序")}
          >
            <option value="updated">{translate("默认排序")}</option>
            <option value="progress">{translate("按进度")}</option>
            <option value="speed">{translate("按速度")}</option>
            <option value="name">{translate("按名称")}</option>
          </select>
        </div>
      </div>

      {actions.error && (
        <p className="shrink-0 px-5 pt-2 text-[11px] text-destructive">
          {describeError(actions.error)}
        </p>
      )}

      {query.isLoading && (
        <p className="px-3 py-8 text-center text-[12px] text-muted-foreground">
          {" "}{translate("连接服务端…")}{" "}</p>
      )}
      {query.isError && (
        <p className="px-3 text-[12px] text-destructive">
          {describeError(query.error)}
        </p>
      )}

      {data && items.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
          <div className="flex size-14 items-center justify-center rounded-3xl bg-muted/60">
            <CheckCircle2 className="size-7 text-emerald-500" aria-hidden />
          </div>
          <div>
            <p className="text-sm font-medium">{translate("当前没有任务")}</p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              {" "}{translate("从采集页粘贴链接开始下载")}{" "}</p>
          </div>
          <Link
            to="/collect"
            className="inline-flex h-8 items-center rounded-xl bg-foreground px-3 text-xs font-medium text-background hover:opacity-90"
          >
            {" "}{translate("去采集")}{" "}</Link>
        </div>
      )}

      {data && items.length > 0 && filtered.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2 py-20 text-center">
          <p className="text-sm font-medium">{translate("当前筛选没有任务")}</p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setStatus("all")
              setSource("all")
              setSearch("")
            }}
          >
            {" "}{translate("清除筛选")}{" "}</Button>
        </div>
      )}

      {filtered.length > 0 && (
        <>
          <div className="mb-1 flex h-10 items-center gap-3 pr-6 pl-9 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              className="size-3.5 accent-primary"
              checked={
                selectedItems.length === filtered.length && filtered.length > 0
              }
              onChange={toggleAll}
              aria-label={translate("全选当前列表")}
            />
            <span>
              {translate("{{p0}} 条", { p0: filtered.length })}{" "}{filtered.length !== items.length ? translate(" · 共 {{p0}}", { p0: items.length }) : ""}
            </span>
            {selectedItems.length > 0 && (
              <>
                <span className="font-medium">{translate("已选")}{" "}{selectedItems.length}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={actions.busy}
                  onClick={bulkPause}
                >
                  {" "}{translate("暂停")}{" "}</Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={actions.busy}
                  onClick={bulkResume}
                >
                  {" "}{translate("继续/重试")}{" "}</Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={actions.busy}
                  onClick={bulkCancel}
                >
                  {" "}{translate("取消")}{" "}</Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={actions.busy}
                  onClick={bulkRemove}
                >
                  {" "}{translate("删除记录")}{" "}</Button>
                <button
                  type="button"
                  className="ml-auto text-muted-foreground hover:text-foreground"
                  onClick={() => setSelected(new Set())}
                >
                  {" "}{translate("取消选择")}{" "}</button>
              </>
            )}
          </div>
          <ScrollArea className="flex-1 overflow-y-auto px-6 pb-6">
            <div className="flex flex-col gap-0.5">
              {filtered.map((item) => (
                <TaskRow
                  key={itemKey(item)}
                  item={item}
                  selected={selected.has(itemKey(item))}
                  busy={actions.busy}
                  now={now}
                  dataUpdatedAt={query.dataUpdatedAt}
                  onToggle={() => toggle(item)}
                  onPause={() => actions.pause.mutate({ id: item.id })}
                  onResume={() => actions.resume.mutate({ id: item.id })}
                  onCancel={() => {
                    if (isLiveTask(item)) {
                      if (
                        !window.confirm(
                          translate("取消「{{p0}}」？已录内容将被丢弃。", { p0: item.title })
                        )
                      ) {
                        return
                      }
                    } else {
                      const heavy = (item.progress ?? 0) > 0.1
                      if (
                        heavy &&
                        !window.confirm(
                          translate("取消「{{p0}}」？已下载进度将保留以便继续。", { p0: item.title })
                        )
                      ) {
                        return
                      }
                    }
                    actions.cancel.mutate({ id: item.id })
                  }}
                  onRemove={() => actions.remove.mutate({ id: item.id })}
                  onOpenAsset={() => openAsset(item)}
                  onOpenUrl={() => openUrl(item)}
                  onReveal={() => reveal(item)}
                  onCopy={(text) => void copyText(text)}
                />
              ))}
            </div>
          </ScrollArea>
        </>
      )}
    </main>
  )
}
