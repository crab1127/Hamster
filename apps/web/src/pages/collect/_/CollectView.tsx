import { translate } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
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
import { useLibraries, useResolvedLibraryId } from "@/api/useCurrentLibrary";
import type {
  CollectQuality,
  DownloadState,
  DownloadTaskDTO,
  ProbeFormatDTO,
  ProbeResultDTO,
} from "@/api/types";
import { describeError } from "@/lib/errors";
import { formatBytes, formatDuration } from "@/lib/format";
import { Content } from "@/components/content";
import { settingValue } from "@/pages/settings/defaults";
import { useSettings } from "@/pages/settings/useSettings";

type CollectTab = "download" | "novel" | "comic" | "music" | "video";

const TABS: { id: CollectTab; label: string }[] = [
  { id: "download", label: translate("下载") },
  { id: "novel", label: translate("小说") },
  { id: "comic", label: translate("漫画") },
  { id: "music", label: translate("音乐") },
  { id: "video", label: translate("影视") },
];

function stateLabel(task: DownloadTaskDTO): string {
  const percent = Math.round(task.progress * 100);
  const showPercent = percent > 0;
  const map: Record<DownloadState, string> = {
    queued: translate("排队中"),
    preparing: translate("准备中"),
    downloading: showPercent ? translate("下载中 {{p0}}%", { p0: percent }) : translate("下载中"),
    paused: showPercent ? translate("已暂停 {{p0}}%", { p0: percent }) : translate("已暂停"),
    completed: translate("已完成"),
    failed: translate("失败"),
    cancelled: translate("已取消"),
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
    seconds >= 60 ? translate("{{p0}} 分 {{p1}} 秒", { p0: Math.floor(seconds / 60), p1: seconds % 60 }) : translate("{{p0}} 秒", { p0: seconds });
  return translate("{{p0}} · 剩 {{p1}}", { p0: speed, p1: eta });
}

function engineLabel(task: DownloadTaskDTO): string | undefined {
  if (task.engine === "aria2") return translate("直链");
  if (task.engine === "http") return "HTTP";
  if (task.engine === "gallerydl") return translate("图集");
  if (task.engine === "ytdlp" || !task.engine) return "yt-dlp";
  return task.engine;
}

function defaultSelector(probe: ProbeResultDTO): string {
  if (probe.route === "gallery") {
    return probe.formats.find((f) => f.selector === "__gallery__")?.selector
      ?? probe.formats[0]?.selector
      ?? "";
  }
  return probe.formats[0]?.selector ?? "";
}

/**
 * 素材采集（迭代 18 → 30）：
 * 直链 → aria2 直接开下；yt-dlp / gallery-dl → 先出结果，用户选择后再下。
 */
export function CollectView() {
  const queryClient = useQueryClient();
  // 默认画质来自设置页；服务端已按值域校验，非法值由 settingValue 回退到 best。
  const settingsQuery = useSettings();
  const defaultQuality = settingValue(
    settingsQuery.data?.values,
    "collect.default_quality",
  ) as CollectQuality;
  const librariesQuery = useLibraries();
  // 落点：当前打开的库 → 默认采集库 → 列表第一个。
  const resolvedId = useResolvedLibraryId();
  const targetLibraryId =
    resolvedId ??
    librariesQuery.data?.current_id ??
    librariesQuery.data?.libraries[0]?.id ??
    null;
  const [tab, setTab] = useState<CollectTab>("download");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeResultDTO | null>(null);
  const [selector, setSelector] = useState("");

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

  const resolveMutation = useMutation({
    mutationFn: collectApi.resolve,
    onSuccess: async (data) => {
      setError(null);
      if (data.status === "ready" && data.probe) {
        setProbe(data.probe);
        setSelector(defaultSelector(data.probe));
        setHint(data.message ?? translate("请选择后下载"));
      } else {
        setProbe(null);
        setSelector("");
        setHint(data.message ?? (data.status === "skipped" ? translate("已跳过") : translate("已加入下载队列")));
        await refreshTasks();
      }
    },
    onError: (cause) => {
      setHint(null);
      setProbe(null);
      setError(describeError(cause));
    },
  });

  const createMutation = useMutation({
    mutationFn: collectApi.create,
    onSuccess: async () => {
      setError(null);
      setHint(translate("已加入下载队列"));
      setProbe(null);
      setSelector("");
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

  const busy = resolveMutation.isPending || createMutation.isPending;
  const canParse = url.trim().length > 0 && !resolveMutation.isPending;

  const submitResolve = () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setError(translate("先粘贴链接"));
      return;
    }
    if (!targetLibraryId) {
      setError(translate("先建一个资源库再采集"));
      return;
    }
    setHint(null);
    setProbe(null);
    resolveMutation.mutate({
      url: trimmed,
      quality: defaultQuality,
      library_id: targetLibraryId,
    });
  };

  const submitSelected = () => {
    if (!probe || !selector) {
      setError(translate("先选择要下载的项"));
      return;
    }
    if (!targetLibraryId) {
      setError(translate("先建一个资源库再采集"));
      return;
    }

    if (probe.route === "gallery") {
      if (selector === "__gallery__") {
        createMutation.mutate({
          library_id: targetLibraryId,
          url: probe.canonical_url || probe.url,
          title: probe.title,
          thumbnail_url: probe.thumbnail_url ?? undefined,
          engine: "gallerydl",
          format_id: `count:${probe.entry_count ?? probe.formats.length - 1}`,
        });
        return;
      }
      // 单图：走 aria2 直链
      createMutation.mutate({
        library_id: targetLibraryId,
        url: selector,
        title: probe.formats.find((f) => f.selector === selector)?.label ?? probe.title,
        engine: "aria2",
      });
      return;
    }

    // yt-dlp：选格式后下载
    createMutation.mutate({
      library_id: targetLibraryId,
      url: probe.canonical_url || probe.url,
      title: probe.title,
      uploader: probe.uploader ?? undefined,
      duration_ms: probe.duration_ms ?? undefined,
      thumbnail_url: probe.thumbnail_url ?? undefined,
      provider: probe.provider ?? undefined,
      quality: defaultQuality,
      format_id: selector,
      engine: "ytdlp",
    });
  };

  const formatChoices: ProbeFormatDTO[] = probe?.formats ?? [];

  return (
    <Content className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="relative flex flex-col items-center px-5 pb-6 pt-10">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(ellipse_at_center,rgba(16,185,129,0.14),transparent_65%)]"
          />

          <div className="relative flex size-14 items-center justify-center rounded-2xl bg-emerald-500 text-white shadow-lg shadow-emerald-500/25">
            <Download className="size-7" strokeWidth={2.25} aria-hidden />
          </div>

          <h1 className="relative mt-5 text-center text-2xl font-semibold tracking-tight text-foreground">
            {" "}{translate("解析链接，开始下载")}{" "}</h1>
          <p className="relative mt-2 text-center text-sm text-muted-foreground">
            {" "}{translate("粘贴视频、音频或文件页面的地址")}{" "}</p>

          <div
            role="tablist"
            aria-label={translate("采集类型")}
            className="relative mt-6 flex flex-wrap items-center justify-center gap-1 rounded-full bg-muted/70 p-1"
          >
            {TABS.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`collect-tab-${item.id}`}
                  onClick={() => {
                    setTab(item.id);
                    setError(null);
                    setHint(null);
                    setProbe(null);
                  }}
                  className={[
                    "rounded-full px-4 py-1.5 text-sm transition-colors",
                    active
                      ? "bg-emerald-500 font-medium text-white shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  ].join(" ")}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {tab === "download" ? (
            <div className="relative mt-6 w-full max-w-2xl">
              <div className="flex h-12 items-center gap-2 rounded-full border border-input bg-card px-4 shadow-sm transition-[border-color,box-shadow] focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/20">
                <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <input
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      submitResolve();
                    }
                  }}
                  placeholder={translate("粘贴页面 URL，例如 https://www.bilibili.com/video/BV...")}
                  aria-label={translate("下载链接")}
                  data-testid="collect-url-input"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
                {url && (
                  <button
                    type="button"
                    aria-label={translate("清空链接")}
                    onClick={() => setUrl("")}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                )}
                <Button
                  type="button"
                  className="h-9 rounded-full px-5"
                  disabled={!canParse}
                  onClick={submitResolve}
                  data-testid="collect-resolve-button"
                >
                  {resolveMutation.isPending ? translate("解析中…") : translate("解析")}
                </Button>
              </div>

              <p className="mt-3 text-center text-[11px] text-muted-foreground">
                {statusQuery.data
                  ? [
                      statusQuery.data.aria2_ready
                        ? `aria2 ${statusQuery.data.aria2_version ?? ""}`.trim()
                        : translate("未装 aria2"),
                      statusQuery.data.ready
                        ? `yt-dlp ${statusQuery.data.ytdlp_version ?? ""}`.trim()
                        : translate("未装 yt-dlp"),
                      statusQuery.data.gallerydl_ready
                        ? `gallery-dl ${statusQuery.data.gallerydl_version ?? ""}`.trim()
                        : translate("未装 gallery-dl"),
                      translate("并发 {{p0}}", { p0: statusQuery.data.max_concurrent }),
                    ].join(" · ")
                  : translate("连接服务端…")}
              </p>
            </div>
          ) : (
            <div className="relative mt-8 max-w-md text-center">
              <p className="text-sm text-muted-foreground">
                「{TABS.find((item) => item.id === tab)?.label}{translate("」将支持关键词搜索后下载，后续迭代接入。")}{" "}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-4"
                onClick={() => setTab("download")}
              >
                {" "}{translate("回到下载")}{" "}</Button>
            </div>
          )}

          {(error || hint) && (
            <p
              className={`relative mt-3 text-center text-[12px] ${
                error ? "text-destructive" : "text-emerald-600"
              }`}
              data-testid="collect-error"
            >
              {error ?? hint}
            </p>
          )}
        </section>

        {/* ---------- 解析结果（需用户确认） ---------- */}
        {probe && (
          <section
            className="border-t border-border/70 px-5 py-4"
            data-testid="collect-probe-result"
          >
            <div className="mx-auto flex w-full max-w-2xl gap-3">
              <div className="h-16 w-24 shrink-0 overflow-hidden rounded-md bg-muted">
                {probe.thumbnail_url ? (
                  <img
                    src={probe.thumbnail_url}
                    alt=""
                    className="size-full object-cover"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={probe.title}>
                  {probe.title}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {[
                    probe.route === "gallery" ? translate("图集") : translate("视频"),
                    probe.uploader,
                    formatDuration(probe.duration_ms ?? undefined),
                    probe.entry_count ? translate("{{p0}} 项", { p0: probe.entry_count }) : undefined,
                    probe.provider,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>

                <div className="mt-3 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {formatChoices.map((fmt) => (
                    <label
                      key={fmt.selector}
                      className="flex cursor-pointer items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-xs hover:border-border hover:bg-muted/40"
                    >
                      <input
                        type="radio"
                        name="collect-probe-format"
                        className="mt-0.5"
                        checked={selector === fmt.selector}
                        onChange={() => setSelector(fmt.selector)}
                      />
                      <span className="min-w-0 break-all">{fmt.label || fmt.selector}</span>
                    </label>
                  ))}
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy || !selector}
                    onClick={submitSelected}
                    data-testid="collect-probe-download"
                  >
                    <Download className="size-3.5" aria-hidden />
                    {createMutation.isPending ? translate("提交中…") : translate("下载所选")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setProbe(null);
                      setSelector("");
                      setHint(null);
                    }}
                  >
                    {" "}{translate("取消")}{" "}</Button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ---------- 任务列表 ---------- */}
        <section className="border-t border-border/70">
          <div className="flex items-center justify-between px-5 py-2.5">
            <h2 className="text-xs font-medium">
              {" "}{translate("下载任务")}{" "}<span className="ml-1 text-[11px] text-muted-foreground">{tasks.length}</span>
            </h2>
            <button
              type="button"
              onClick={() => void refreshTasks()}
              className="text-[11px] text-muted-foreground hover:text-foreground"
            >
              {" "}{translate("刷新")}{" "}</button>
          </div>

          {tasks.length === 0 && !tasksQuery.isLoading && (
            <p className="px-5 pb-4 text-[11px] text-muted-foreground">
              {" "}{translate("还没有任务。粘贴链接后点「解析」；站点页 / 图集需选择后再下载。")}{" "}</p>
          )}

          <ul className="divide-y divide-border">
            {tasks.map((task) => (
              <li key={task.id} data-testid={`collect-task-${task.id}`} className="px-5 py-2.5">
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
                        engineLabel(task),
                        task.uploader,
                        task.engine === "gallerydl"
                          ? task.bytes_total > 0
                            ? translate("{{p0}}/{{p1}} 个", { p0: task.bytes_downloaded, p1: task.bytes_total })
                            : undefined
                          : task.bytes_total > 0
                            ? `${formatBytes(task.bytes_downloaded)} / ${formatBytes(task.bytes_total)}`
                            : undefined,
                        speedText(task),
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </p>
                    {(isRunning(task) || task.state === "paused") && (
                      <Progress
                        className="mt-1.5 h-1"
                        value={Math.round(task.progress * 100)}
                      />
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
                        aria-label={translate("暂停下载")}
                        disabled={actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ action: "pause", id: task.id })}
                      >
                        <Pause className="size-3.5" aria-hidden />
                        {" "}{translate("暂停")}{" "}</Button>
                    )}

                    {(task.state === "paused" || task.state === "failed") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`collect-task-${task.id}-resume`}
                        aria-label={translate("继续下载")}
                        disabled={actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ action: "resume", id: task.id })}
                      >
                        {task.state === "failed" ? (
                          <RotateCcw className="size-3.5" aria-hidden />
                        ) : (
                          <Play className="size-3.5" aria-hidden />
                        )}
                        {task.state === "failed" ? translate("重试") : translate("继续")}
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
                          aria-label={translate("取消下载")}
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
                        aria-label={translate("删除任务记录")}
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
    </Content>
  );
}
