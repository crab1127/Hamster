import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Globe2,
  Link2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { Progress } from "@hdm/ui/components/progress";
import { collectApi } from "@/api/assets";
import type {
  CollectQuality,
  CollectSearchItemDTO,
  DownloadState,
  DownloadTaskDTO,
} from "@/api/types";
import { describeError } from "@/lib/errors";
import { formatBytes, formatDuration } from "@/lib/format";

const PROVIDERS = [
  { value: "bilibili", label: "B 站" },
  { value: "youtube", label: "YouTube" },
];

const QUALITIES: { value: CollectQuality; label: string }[] = [
  { value: "best", label: "最佳画质" },
  { value: "p1080", label: "≤ 1080P" },
  { value: "p720", label: "≤ 720P" },
  { value: "audio", label: "仅音频（mp3）" },
];

const LIMITS = [8, 12, 20];

/** 采集域的任务状态文案；`downloading` 带上百分比，其余用固定词。 */
function stateLabel(task: DownloadTaskDTO): string {
  // 不到 0.5% 时四舍五入成 0%，写「下载中 0%」比不写更让人困惑
  const percent = Math.round(task.progress * 100);
  const showPercent = percent > 0;
  const map: Record<DownloadState, string> = {
    queued: "排队中",
    preparing: "准备中",
    downloading: showPercent ? `下载中 ${percent}%` : "下载中",
    // 暂停时进度条不动了，数字是唯一的进度线索，别省掉
    paused: showPercent ? `已暂停 ${percent}%` : "已暂停",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
  };
  return map[task.state] ?? task.state;
}

function stateClass(task: DownloadTaskDTO): string {
  switch (task.state) {
    case "completed":
      return "text-emerald-600";
    case "failed":
      return "text-destructive";
    case "paused":
      return "text-amber-600";
    case "cancelled":
      return "text-muted-foreground";
    default:
      return "text-foreground";
  }
}

function isRunning(task: DownloadTaskDTO): boolean {
  return task.state === "preparing" || task.state === "downloading";
}

/** 速度与剩余时间：只在真正下载时给，避免「还剩 0 秒」这种假信息。 */
function speedText(task: DownloadTaskDTO): string | undefined {
  if (!isRunning(task) || !task.speed_bps) {
    return undefined;
  }
  const speed = `${formatBytes(task.speed_bps)}/s`;
  if (!task.eta_seconds) {
    return speed;
  }
  const seconds = task.eta_seconds;
  const eta =
    seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
  return `${speed} · 剩 ${eta}`;
}

/**
 * 素材采集（迭代 18 / D-061）：关键词搜索 → 选中下载 → 任务列表可暂停 / 继续 / 取消。
 *
 * 进度靠轮询：有在跑的任务时 1s 一次，空闲时停。用轮询而不是 SSE，是因为
 * 采集页只在打开时才关心进度，没必要时时广播（SSE 留给素材库的失效通知）。
 */
export function CollectView() {
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  const [provider, setProvider] = useState("bilibili");
  const [quality, setQuality] = useState<CollectQuality>("best");
  const [limit, setLimit] = useState(8);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  // 搜索结果只在点「搜索」后才存在；用 state 而不是 useQuery，避免边输边打上游
  const [searched, setSearched] = useState<{
    keyword: string;
    items: CollectSearchItemDTO[];
  } | null>(null);

  const statusQuery = useQuery({
    queryKey: ["collect", "status"],
    queryFn: collectApi.status,
    staleTime: 60_000,
    retry: false,
  });

  const tasksQuery = useQuery({
    queryKey: ["collect", "tasks"],
    queryFn: collectApi.tasks,
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      return rows.some(isRunning) ? 1000 : false;
    },
  });

  const tasks = tasksQuery.data ?? [];

  // 有任务完成 → 素材库列表要刷新（新素材进来了）。
  // 依赖用「已入库的任务 id 拼串」而不是 tasks 数组：数组每次渲染都是新引用，
  // 会让 effect 每帧重跑（react-hooks 规则会警告）。字符串是值比较，稳定。
  const loadedTaskIds = tasks
    .filter((task) => task.state === "completed" && task.asset_id)
    .map((task) => task.id)
    .join(",");
  const seenLoaded = useRef("");
  useEffect(() => {
    if (loadedTaskIds && loadedTaskIds !== seenLoaded.current) {
      seenLoaded.current = loadedTaskIds;
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    }
  }, [loadedTaskIds, queryClient]);

  const refreshTasks = () => queryClient.invalidateQueries({ queryKey: ["collect", "tasks"] });

  const searchMutation = useMutation({
    mutationFn: (payload: { keyword: string; provider: string; limit: number }) =>
      collectApi.search(payload.keyword, payload.provider, payload.limit),
    onSuccess: (data, payload) => {
      setError(null);
      setSearched({ keyword: payload.keyword, items: data.items });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const createMutation = useMutation({
    mutationFn: collectApi.create,
    onSuccess: async () => {
      setError(null);
      await refreshTasks();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const actionMutation = useMutation({
    mutationFn: (payload: { action: "pause" | "resume" | "cancel" | "remove"; id: string }) => {
      switch (payload.action) {
        case "pause":
          return collectApi.pause(payload.id);
        case "resume":
          return collectApi.resume(payload.id);
        case "cancel":
          return collectApi.cancel(payload.id);
        default:
          return collectApi.remove(payload.id);
      }
    },
    onSuccess: async () => {
      setError(null);
      await refreshTasks();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const ready = statusQuery.data?.ready ?? false;
  const busy = createMutation.isPending;

  const submitSearch = () => {
    const trimmed = keyword.trim();
    if (!trimmed) {
      setError("先输入关键词");
      return;
    }
    if (!ready) {
      setError("还缺 yt-dlp：设置 → 外部工具 里下载后即可搜索");
      return;
    }
    searchMutation.mutate({ keyword: trimmed, provider, limit });
  };

  const downloadResult = (item: CollectSearchItemDTO) => {
    createMutation.mutate({
      video_id: item.id,
      provider: item.provider,
      title: item.title,
      uploader: item.uploader,
      duration_ms: item.duration_ms,
      thumbnail_url: item.thumbnail_url,
      quality,
    });
  };

  const downloadUrl = () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setError("先粘贴链接");
      return;
    }
    createMutation.mutate({ url: trimmed, quality });
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-sm">
        <div className="min-w-0">
          <h1 className="text-[15px] font-semibold tracking-tight">素材采集</h1>
          <p className="text-[11px] text-muted-foreground">
            {statusQuery.data
              ? ready
                ? `搜索与下载由 yt-dlp ${statusQuery.data.ytdlp_version ?? ""} 提供，下载完成后自动入库。`
                : (statusQuery.data.note ?? "缺少 yt-dlp，无法采集。")
              : "连接服务端…"}
          </p>
        </div>
        <div className="shrink-0 text-right text-[11px] text-muted-foreground">
          <div>目录：{statusQuery.data?.download_dir ?? "—"}</div>
          <div>并发上限 {statusQuery.data?.max_concurrent ?? "—"}，超出自动排队</div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* ---------- 搜索 ---------- */}
        <section className="border-b border-border/70 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-9 min-w-0 max-w-2xl flex-1 items-center gap-2 rounded-lg border border-input bg-card px-3 shadow-sm transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25">
              <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    submitSearch();
                  }
                }}
                placeholder="搜索视频（回车开始）"
                aria-label="采集关键词"
                data-testid="collect-search-input"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              />
              {keyword && (
                <button
                  type="button"
                  aria-label="清空关键词"
                  onClick={() => setKeyword("")}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              )}
            </div>

            <select
              aria-label="采集来源"
              value={provider}
              onChange={(event) => setProvider(event.target.value)}
              className="h-9 rounded-lg border border-input bg-card px-2.5 text-xs shadow-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            >
              {PROVIDERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>

            <select
              aria-label="采集画质"
              value={quality}
              onChange={(event) => setQuality(event.target.value as CollectQuality)}
              data-testid="collect-quality"
              className="h-9 rounded-lg border border-input bg-card px-2.5 text-xs shadow-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            >
              {QUALITIES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>

            <select
              aria-label="结果条数"
              value={limit}
              onChange={(event) => setLimit(Number(event.target.value))}
              className="h-9 rounded-lg border border-input bg-card px-2.5 text-xs shadow-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            >
              {LIMITS.map((value) => (
                <option key={value} value={value}>
                  {value} 条
                </option>
              ))}
            </select>

            <Button
              type="button"
              className="h-9 px-4"
              disabled={searchMutation.isPending || !ready}
              onClick={submitSearch}
              data-testid="collect-search-button"
            >
              {searchMutation.isPending ? "搜索中…" : "搜索"}
            </Button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div className="flex h-9 min-w-0 max-w-2xl flex-1 items-center gap-2 rounded-lg border border-input bg-card px-3 shadow-sm transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25">
              <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    downloadUrl();
                  }
                }}
                placeholder="或直接粘贴视频链接"
                aria-label="视频链接"
                data-testid="collect-url-input"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Button
              type="button"
              className="h-9 px-3"
              variant="outline"
              disabled={busy || !ready}
              onClick={downloadUrl}
              data-testid="collect-url-button"
            >
              <Globe2 className="size-3.5" aria-hidden />
              下载链接
            </Button>
          </div>

          {error && (
            <p className="mt-2 text-[11px] text-destructive" data-testid="collect-error">
              {error}
            </p>
          )}
        </section>

        {/* ---------- 搜索结果 ---------- */}
        {searchMutation.isPending && (
          <p className="px-4 py-3 text-[11px] text-muted-foreground">
            正在搜索… 每条结果都要单独解析，{limit} 条大约需要 {Math.ceil(limit * 0.8)} 秒。
          </p>
        )}

        {!searchMutation.isPending && searched && (
          <section className="border-b border-border">
            <div className="flex items-center justify-between px-4 py-2">
              <h2 className="text-xs font-medium">
                「{searched.keyword}」的结果
                <span className="ml-1 text-[11px] text-muted-foreground">
                  {searched.items.length} 条
                </span>
              </h2>
              <button
                type="button"
                onClick={() => setSearched(null)}
                className="text-[11px] text-muted-foreground hover:text-foreground"
              >
                收起
              </button>
            </div>
            {searched.items.length === 0 && (
              <p className="px-4 pb-3 text-[11px] text-muted-foreground">
                没有结果，换个关键词试试。
              </p>
            )}
            <ul className="divide-y divide-border">
              {searched.items.map((item) => (
                <li
                  key={`${item.provider}-${item.id}`}
                  data-testid={`collect-result-${item.id}`}
                  className="flex items-center gap-3 px-4 py-2"
                >
                  <div className="h-12 w-20 shrink-0 overflow-hidden bg-muted">
                    {item.thumbnail_url ? (
                      <img
                        src={item.thumbnail_url}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="size-full object-cover"
                      />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs" title={item.title}>
                      {item.title || item.id}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {[
                        item.uploader,
                        formatDuration(item.duration_ms),
                        item.view_count ? `${item.view_count} 播放` : undefined,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => downloadResult(item)}
                    aria-label={`下载 ${item.title || item.id}`}
                    data-testid={`collect-download-${item.id}`}
                  >
                    <Download className="size-3.5" aria-hidden />
                    下载
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ---------- 任务列表 ---------- */}
        <section>
          <div className="flex items-center justify-between px-4 py-2">
            <h2 className="text-xs font-medium">
              下载任务
              <span className="ml-1 text-[11px] text-muted-foreground">{tasks.length}</span>
            </h2>
            <button
              type="button"
              onClick={() => void refreshTasks()}
              className="text-[11px] text-muted-foreground hover:text-foreground"
            >
              刷新
            </button>
          </div>

          {tasks.length === 0 && !tasksQuery.isLoading && (
            <p className="px-4 pb-4 text-[11px] text-muted-foreground">
              还没有任务。搜索结果点「下载」，或粘贴链接。
            </p>
          )}

          <ul className="divide-y divide-border">
            {tasks.map((task) => (
              <li key={task.id} data-testid={`collect-task-${task.id}`} className="px-4 py-2">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="truncate text-xs" title={task.title ?? task.url}>
                        {task.title ?? task.video_id ?? task.url}
                      </p>
                      <span
                        className={`shrink-0 text-[11px] ${stateClass(task)}`}
                        data-testid={`collect-task-${task.id}-state`}
                      >
                        {stateLabel(task)}
                      </span>
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {[
                        task.uploader,
                        QUALITIES.find((item) => item.value === task.quality)?.label,
                        task.bytes_total > 0
                          ? `${formatBytes(task.bytes_downloaded)} / ${formatBytes(task.bytes_total)}`
                          : undefined,
                        speedText(task),
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </p>
                    {(isRunning(task) || task.state === "paused") && (
                      <Progress className="mt-1.5 h-1" value={Math.round(task.progress * 100)} />
                    )}
                    {task.error && (
                      <p className="mt-1 text-[11px] text-destructive">{task.error}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {isRunning(task) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`collect-task-${task.id}-pause`}
                        aria-label="暂停下载"
                        disabled={actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ action: "pause", id: task.id })}
                      >
                        <Pause className="size-3.5" aria-hidden />
                        暂停
                      </Button>
                    )}

                    {(task.state === "paused" || task.state === "failed") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`collect-task-${task.id}-resume`}
                        aria-label="继续下载"
                        disabled={actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ action: "resume", id: task.id })}
                      >
                        {task.state === "failed" ? (
                          <RotateCcw className="size-3.5" aria-hidden />
                        ) : (
                          <Play className="size-3.5" aria-hidden />
                        )}
                        {task.state === "failed" ? "重试" : "继续"}
                      </Button>
                    )}

                    {task.state !== "completed" &&
                      task.state !== "cancelled" &&
                      task.state !== "failed" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-testid={`collect-task-${task.id}-cancel`}
                          aria-label="取消下载"
                          disabled={actionMutation.isPending}
                          onClick={() => actionMutation.mutate({ action: "cancel", id: task.id })}
                        >
                          <X className="size-3.5" aria-hidden />
                        </Button>
                      )}

                    {(task.state === "completed" ||
                      task.state === "cancelled" ||
                      task.state === "failed") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid={`collect-task-${task.id}-remove`}
                        aria-label="删除任务记录"
                        disabled={actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ action: "remove", id: task.id })}
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
