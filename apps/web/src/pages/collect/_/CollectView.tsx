import { translate } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { Progress } from "@hdm/ui/components/progress";
import { toast } from "@hdm/ui/components/toast";
import { collectApi, subscriptionsApi, tasksApi } from "@/api/assets";
import { useLibraries, useResolvedLibraryId } from "@/api/useCurrentLibrary";
import type {
  CollectQuality,
  CreateTaskRequest,
  DownloadState,
  DownloadTaskDTO,
  ProbeFormatDTO,
  ProbeResponseDTO,
  TaskOptions,
} from "@/api/types";
import { describeError } from "@/lib/errors";
import { useCollectTaskEvents } from "@/live/useCollectTaskEvents";
import { formatBytes, formatDuration } from "@/lib/format";
import { Content } from "@/components/content";
import { settingValue } from "@/pages/settings/defaults";
import { useSettings } from "@/pages/settings/useSettings";
import { COLLECT_LIVE_PATH } from "../_paths";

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

function kindLabel(task: DownloadTaskDTO): string {
  switch (task.kind) {
    case "direct":
      return translate("直链");
    case "gallery_dl":
      return translate("图集");
    case "torrent":
      return translate("种子");
    default:
      return "yt-dlp";
  }
}

function mediaTypeLabel(value?: string | null): string | undefined {
  switch (value) {
    case "video":
      return translate("视频");
    case "audio":
      return translate("音频");
    case "image":
      return translate("图片");
    case "playlist":
      return translate("播放列表");
    case "unknown":
      return translate("文件");
    default:
      return undefined;
  }
}

/** 连接超时给一句可操作的提示；其他错误原样展示。 */
function timeoutTip(error?: string | null): string | undefined {
  if (!error) {
    return undefined;
  }
  const lower = error.toLowerCase();
  if (lower.includes("timed out") || lower.includes("timeout")) {
    return translate("上游 CDN 连接超时：点「重试」再试；反复失败可改用浏览器嗅探直链走 aria2。");
  }
  return undefined;
}

function defaultSelector(formats: ProbeFormatDTO[]): string {
  return formats[0]?.selector ?? "";
}

/**
 * 左栏解析到直播间后自动同步到右栏「直播间」列表的状态。
 * `idle` = 非直播解析；`done` 表示已落库（服务端首查可能已起录制任务）。
 */
type LiveSyncState =
  | { phase: "idle" }
  | { phase: "pending" }
  | { phase: "done"; isLive: boolean }
  | { phase: "error"; message: string };

type SelectedFormatExt = string | undefined;

/**
 * 素材采集：
 * 解析（只读）→ 用户确认选择与输出文件名 → 创建任务（收到即开始下载）。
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
  const navigate = useNavigate();
  const [tab, setTab] = useState<CollectTab>("download");
  const [liveSync, setLiveSync] = useState<LiveSyncState>({ phase: "idle" });
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeResponseDTO | null>(null);
  const [selector, setSelector] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileType, setFileType] = useState("");
  const [extension, setExtension] = useState("");
  const [torrentSelection, setTorrentSelection] = useState<number[]>([]);
  const torrentInputRef = useRef<HTMLInputElement | null>(null);
  // 直播间自动同步的请求序号：取消/重新解析后，旧请求的回调不得再改当前状态。
  const liveSyncToken = useRef(0);

  const statusQuery = useQuery({
    queryKey: ["collect", "status"],
    queryFn: collectApi.status,
    staleTime: 60_000,
    retry: false,
  });

  // 进度由 SSE 直接写缓存；这里只在进页面 / 手动刷新 / 建任务时拉一次。
  const liveStatus = useCollectTaskEvents();

  const tasksQuery = useQuery({
    queryKey: ["collect", "tasks"],
    queryFn: collectApi.tasks,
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

  const clearSelection = () => {
    liveSyncToken.current += 1;
    setProbe(null);
    setSelector("");
    setTorrentSelection([]);
    setLiveSync({ phase: "idle" });
  };

  /**
   * 解析到直播间地址时自动加入右栏「直播间」列表。
   * 服务端创建订阅后会立刻首查：正在直播则直接建录制任务并 pump。
   */
  const syncLiveMutation = useMutation({
    mutationFn: (payload: { url: string; title?: string; token: number }) =>
      subscriptionsApi.create({
        kind: "live",
        url: payload.url,
        library_id: targetLibraryId ?? undefined,
        quality_id: defaultQuality,
        title: payload.title?.trim() || undefined,
        headers: [],
      }),
    onSuccess: (target, variables) => {
      if (variables.token !== liveSyncToken.current) {
        return;
      }
      setLiveSync({ phase: "done", isLive: target.is_live });
      // 跳到直播间路由，让新加入的房间与录制状态立即可见。
      navigate(COLLECT_LIVE_PATH);
      toast.add({
        title: target.is_live
          ? translate("已加入直播间列表，自动录制已开始")
          : translate("已加入直播间列表，开播后自动录制"),
        type: "success",
      });
      void queryClient.invalidateQueries({ queryKey: ["collect", "subscriptions"] });
      void refreshTasks();
    },
    onError: (cause, variables) => {
      if (variables.token !== liveSyncToken.current) {
        return;
      }
      setLiveSync({ phase: "error", message: describeError(cause) });
    },
  });

  const startLiveSync = (content: { url: string; canonical_url: string; title: string }) => {
    const liveUrl = (content.canonical_url || content.url).trim();
    if (!liveUrl) {
      setLiveSync({ phase: "error", message: translate("缺少直播间链接") });
      return;
    }
    const token = liveSyncToken.current + 1;
    liveSyncToken.current = token;
    setLiveSync({ phase: "pending" });
    syncLiveMutation.mutate({ url: liveUrl, title: content.title, token });
  };

  const applyProbe = (data: ProbeResponseDTO) => {
    clearSelection();
    setError(null);
    setProbe(data);
    setFileName("");
    setFileType("");
    setExtension("");
    switch (data.kind) {
      case "direct": {
        setFileName(data.content.file_name);
        setExtension(data.content.extension ?? "");
        setFileType(
          data.content.media_type === "unknown" ? "" : data.content.media_type,
        );
        setHint(translate("这是一个直链，确认文件名后即可下载"));
        break;
      }
      case "ytdlp": {
        setSelector(defaultSelector(data.content.formats));
        setFileType(
          data.content.media_type === "unknown" ? "" : data.content.media_type,
        );
        if (data.content.is_live && !data.content.is_playlist) {
          setHint(translate("解析到直播间「{{p0}}」", { p0: data.content.title }));
          startLiveSync(data.content);
          break;
        }
        const label = data.content.is_playlist
          ? translate("播放列表")
          : translate("单视频");
        const base = data.content.cached
          ? translate("解析到{{p0}}「{{p1}}」（缓存），请选择格式后下载", {
              p0: label,
              p1: data.content.title,
            })
          : translate("解析到{{p0}}「{{p1}}」，请选择格式后下载", {
              p0: label,
              p1: data.content.title,
            });
        setHint(
          data.content.is_playlist
            ? base
            : `${base}${translate("；单视频易遇 CDN 超时，失败时可重试或改用浏览器嗅探直链")}`,
        );
        break;
      }
      case "gallery_dl": {
        setFileType("image");
        setHint(
          translate("解析到图集「{{p0}}」（{{p1}} 项），确认后下载整集", {
            p0: data.content.title,
            p1: data.content.entry_count,
          }),
        );
        break;
      }
      case "torrent": {
        setTorrentSelection(data.content.files.map((file) => file.index));
        setHint(
          translate("已解析种子「{{p0}}」（{{p1}} 个文件），勾选要下载的文件", {
            p0: data.content.name,
            p1: data.content.files.length,
          }),
        );
        break;
      }
    }
  };

  const probeMutation = useMutation({
    mutationFn: collectApi.probe,
    onSuccess: applyProbe,
    onError: (cause) => {
      setHint(null);
      clearSelection();
      setError(describeError(cause));
    },
  });

  const torrentMutation = useMutation({
    mutationFn: (file: File) => collectApi.probeTorrent(file),
    onSuccess: applyProbe,
    onError: (cause) => {
      setHint(null);
      clearSelection();
      setError(describeError(cause));
    },
  });

  const createMutation = useMutation({
    mutationFn: collectApi.create,
    onSuccess: async () => {
      setError(null);
      setHint(translate("已加入下载队列"));
      clearSelection();
      setFileName("");
      setFileType("");
      setExtension("");
      await refreshTasks();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const actionMutation = useMutation({
    mutationFn: (payload: { action: "pause" | "resume" | "cancel" | "remove"; id: string }) => {
      const id = tasksApi.downloadId(payload.id);
      switch (payload.action) {
        case "pause":
          return tasksApi.pause(id);
        case "resume":
          return tasksApi.resume(id);
        case "cancel":
          return tasksApi.cancel(id);
        default:
          return tasksApi.remove(id);
      }
    },
    onSuccess: async () => {
      setError(null);
      await refreshTasks();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const busy =
    probeMutation.isPending || torrentMutation.isPending || createMutation.isPending;
  const canParse = url.trim().length > 0 && !probeMutation.isPending;

  const submitProbe = () => {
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
    clearSelection();
    probeMutation.mutate({ url: trimmed });
  };

  const submitTorrentFile = (file: File | undefined) => {
    if (!file) {
      return;
    }
    if (!targetLibraryId) {
      setError(translate("先建一个资源库再采集"));
      return;
    }
    setHint(null);
    setUrl("");
    clearSelection();
    torrentMutation.mutate(file);
  };

  const buildOptions = (): TaskOptions => {
    const options: TaskOptions = {
      library_id: targetLibraryId ?? undefined,
    };
    const name = fileName.trim();
    if (name) {
      options.file_name = name;
    }
    const type = fileType.trim();
    if (type) {
      options.file_type = type;
    }
    const ext = extension.trim().replace(/^\.+/, "");
    if (ext) {
      options.extension = ext;
    }
    return options;
  };

  const submitCreate = () => {
    if (!probe) {
      setError(translate("先解析链接"));
      return;
    }
    if (!targetLibraryId) {
      setError(translate("先建一个资源库再采集"));
      return;
    }
    if (
      probe.kind === "ytdlp" &&
      probe.content.is_live &&
      !probe.content.is_playlist &&
      (liveSync.phase === "pending" || liveSync.phase === "done")
    ) {
      setError(translate("直播间已加入列表，将自动录制"));
      return;
    }
    const options = buildOptions();
    let request: CreateTaskRequest;
    switch (probe.kind) {
      case "direct": {
        request = {
          kind: "direct",
          selection: {
            ...options,
            url: probe.content.canonical_url || probe.content.url,
          },
        };
        break;
      }
      case "ytdlp": {
        request = {
          kind: "ytdlp",
          selection: {
            ...options,
            url: probe.content.canonical_url || probe.content.url,
            title: probe.content.title,
            uploader: probe.content.uploader ?? undefined,
            duration_ms: probe.content.duration_ms ?? undefined,
            thumbnail_url: probe.content.thumbnail_url ?? undefined,
            provider: probe.content.provider ?? undefined,
            quality: defaultQuality,
            format_id: selector || undefined,
          },
        };
        break;
      }
      case "gallery_dl": {
        request = {
          kind: "gallery_dl",
          selection: {
            ...options,
            url: probe.content.url,
            title: probe.content.title,
          },
        };
        break;
      }
      case "torrent": {
        const all = probe.content.files.length;
        const picked = torrentSelection.slice().sort((a, b) => a - b);
        if (picked.length === 0) {
          setError(translate("至少选择一个要下载的文件"));
          return;
        }
        request = {
          kind: "torrent",
          selection: {
            ...options,
            token: probe.content.token,
            files: picked.length === all ? undefined : picked,
          },
        };
        break;
      }
    }
    setError(null);
    createMutation.mutate(request);
  };

  const toggleTorrentFile = (index: number) => {
    setTorrentSelection((current) =>
      current.includes(index)
        ? current.filter((item) => item !== index)
        : [...current, index],
    );
  };

  const ytdlpFormats: ProbeFormatDTO[] = probe?.kind === "ytdlp" ? probe.content.formats : [];

  const isSelectedFormatExt = (): SelectedFormatExt =>
    probe?.kind === "ytdlp"
      ? probe.content.formats.find((fmt) => fmt.selector === selector)?.ext ?? undefined
      : undefined;

  // 直播间解析由右栏订阅托管（同步中 / 已加入）：隐藏手动下载，避免与自动录制重复建任务。
  const liveManaged =
    probe?.kind === "ytdlp" &&
    probe.content.is_live &&
    !probe.content.is_playlist &&
    (liveSync.phase === "pending" || liveSync.phase === "done");

  const retryLiveSync = () => {
    if (
      probe?.kind === "ytdlp" &&
      probe.content.is_live &&
      !probe.content.is_playlist
    ) {
      startLiveSync(probe.content);
    }
  };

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
            {" "}{translate("粘贴视频、音频或文件页面的地址，也可以上传种子文件")}{" "}</p>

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
                    clearSelection();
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
                      submitProbe();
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
                  variant="outline"
                  className="h-9 shrink-0 rounded-full px-3"
                  disabled={busy}
                  onClick={() => torrentInputRef.current?.click()}
                  data-testid="collect-torrent-upload"
                  title={translate("上传 .torrent 种子文件")}
                >
                  <Upload className="size-4" aria-hidden />
                  <span className="ml-1 hidden sm:inline">{translate("种子")}</span>
                </Button>
                <input
                  ref={torrentInputRef}
                  type="file"
                  accept=".torrent,application/x-bittorrent"
                  className="hidden"
                  data-testid="collect-torrent-input"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    submitTorrentFile(file);
                    // 允许重复选择同一个文件
                    event.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  className="h-9 rounded-full px-5"
                  disabled={!canParse}
                  onClick={submitProbe}
                  data-testid="collect-resolve-button"
                >
                  {probeMutation.isPending ? translate("解析中…") : translate("解析")}
                </Button>
              </div>

              <p className="mt-3 text-center text-[11px] text-muted-foreground">
                {torrentMutation.isPending
                  ? translate("正在解析种子…")
                  : statusQuery.data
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
              <p className="mt-1 text-center text-[11px] text-muted-foreground">
                {translate("直链/种子走 aria2 · 图集走 gallery-dl · 播放列表/直播走 yt-dlp；单视频建议优先用浏览器嗅探直链")}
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
                {probe.kind === "ytdlp" && probe.content.thumbnail_url ? (
                  <img
                    src={probe.content.thumbnail_url}
                    alt=""
                    className="size-full object-cover"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                ) : probe.kind === "gallery_dl" && probe.content.items[0] ? (
                  <img
                    src={probe.content.items[0].url}
                    alt=""
                    className="size-full object-cover"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                {probe.kind === "direct" && (
                  <>
                    <p className="truncate text-sm font-medium" title={probe.content.file_name}>
                      {probe.content.file_name}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {[
                        translate("直链"),
                        mediaTypeLabel(probe.content.media_type),
                        probe.content.extension,
                        probe.content.size ? formatBytes(probe.content.size) : undefined,
                        probe.content.cached ? translate("命中缓存") : undefined,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </>
                )}

                {probe.kind === "ytdlp" && (
                  <>
                    <p className="truncate text-sm font-medium" title={probe.content.title}>
                      {probe.content.title}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {[
                        mediaTypeLabel(probe.content.media_type) ?? translate("视频"),
                        probe.content.is_live ? translate("直播中") : undefined,
                        probe.content.uploader,
                        formatDuration(probe.content.duration_ms ?? undefined),
                        probe.content.entry_count
                          ? translate("{{p0}} 项", { p0: probe.content.entry_count })
                          : undefined,
                        probe.content.provider,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {probe.content.is_live &&
                      !probe.content.is_playlist &&
                      liveSync.phase !== "idle" && (
                      <div
                        className={`mt-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                          liveSync.phase === "error"
                            ? "border-destructive/30 bg-destructive/5"
                            : liveSync.phase === "done"
                              ? "border-emerald-500/30 bg-emerald-500/5"
                              : "border-border/70 bg-muted/40"
                        }`}
                        data-testid="collect-live-sync"
                      >
                        {liveSync.phase === "pending" && (
                          <span className="text-muted-foreground">
                            {translate("正在同步加入直播间列表并检查开播状态…")}
                          </span>
                        )}
                        {liveSync.phase === "done" && (
                          <span className="text-emerald-600">
                            {liveSync.isLive
                              ? translate("已加入直播间列表并自动开始录制")
                              : translate("已加入直播间列表，开播后会自动录制")}
                          </span>
                        )}
                        {liveSync.phase === "error" && (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="break-all text-destructive">
                              {translate("同步加入直播间列表失败：{{p0}}", {
                                p0: liveSync.message,
                              })}
                            </span>
                            <button
                              type="button"
                              className="text-emerald-600 hover:underline"
                              onClick={retryLiveSync}
                              data-testid="collect-live-sync-retry"
                            >
                              {translate("重试同步")}
                            </button>
                          </span>
                        )}
                      </div>
                    )}
                    {!liveManaged && (
                      <div className="mt-3 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                        {ytdlpFormats.map((fmt) => (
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
                    )}
                  </>
                )}

                {probe.kind === "gallery_dl" && (
                  <>
                    <p className="truncate text-sm font-medium" title={probe.content.title}>
                      {probe.content.title}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {[
                        translate("图集"),
                        translate("{{p0}} 项", { p0: probe.content.entry_count }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto pr-1 text-[11px] text-muted-foreground">
                      {probe.content.items.slice(0, 20).map((item) => (
                        <li key={`${item.index}-${item.url}`} className="truncate" title={item.url}>
                          {item.index}. {item.file_name}
                        </li>
                      ))}
                      {probe.content.entry_count > 20 && (
                        <li>{translate("…以及另外 {{p0}} 项", { p0: probe.content.entry_count - 20 })}</li>
                      )}
                    </ul>
                  </>
                )}

                {probe.kind === "torrent" && (
                  <>
                    <p className="truncate text-sm font-medium" title={probe.content.name}>
                      {probe.content.name}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {[
                        translate("种子"),
                        translate("{{p0}} 个文件", { p0: probe.content.files.length }),
                        formatBytes(probe.content.total_size),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <div className="mt-2 flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        className="text-emerald-600 hover:underline"
                        onClick={() =>
                          setTorrentSelection(probe.content.files.map((file) => file.index))
                        }
                      >
                        {translate("全选")}
                      </button>
                      <button
                        type="button"
                        className="text-muted-foreground hover:underline"
                        onClick={() => setTorrentSelection([])}
                      >
                        {translate("清空")}
                      </button>
                      <span className="text-muted-foreground">
                        {translate("已选 {{p0}}/{{p1}}", {
                          p0: torrentSelection.length,
                          p1: probe.content.files.length,
                        })}
                      </span>
                    </div>
                    <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto pr-1 text-[11px]">
                      {probe.content.files.slice(0, 200).map((file) => (
                        <li key={`${file.index}-${file.path}`} className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={torrentSelection.includes(file.index)}
                            onChange={() => toggleTorrentFile(file.index)}
                          />
                          <span className="min-w-0 flex-1 break-all" title={file.path}>
                            {file.path}
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {formatBytes(file.size)}
                          </span>
                        </li>
                      ))}
                      {probe.content.files.length > 200 && (
                        <li className="text-muted-foreground">
                          {translate("…以及另外 {{p0}} 个文件", {
                            p0: probe.content.files.length - 200,
                          })}
                        </li>
                      )}
                    </ul>
                  </>
                )}

                {/* 下载后的文件名 / 类型 / 后缀（可选） */}
                {!liveManaged && (
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                    {translate("文件名（可选）")}
                    <input
                      value={fileName}
                      onChange={(event) => setFileName(event.target.value)}
                      placeholder={translate("缺省用解析结果")}
                      data-testid="collect-file-name"
                      className="h-8 rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-emerald-500/60"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                    {translate("后缀名（可选）")}
                    <input
                      value={extension}
                      onChange={(event) => setExtension(event.target.value)}
                      placeholder={isSelectedFormatExt() ?? "mp4"}
                      data-testid="collect-file-extension"
                      className="h-8 rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-emerald-500/60"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                    {translate("文件类型（可选）")}
                    <input
                      value={fileType}
                      onChange={(event) => setFileType(event.target.value)}
                      placeholder="video / audio / image"
                      data-testid="collect-file-type"
                      className="h-8 rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-emerald-500/60"
                    />
                  </label>
                </div>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {!liveManaged && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={submitCreate}
                      data-testid="collect-probe-download"
                    >
                      <Download className="size-3.5" aria-hidden />
                      {createMutation.isPending ? translate("提交中…") : translate("开始下载")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      clearSelection();
                      setFileName("");
                      setFileType("");
                      setExtension("");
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
              <span
                className={`ml-2 inline-block size-1.5 rounded-full align-middle ${liveStatus === "open" ? "bg-emerald-500" : "bg-amber-500"}`}
                title={liveStatus === "open" ? "实时更新已连接" : "实时更新未连接"}
              />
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
              {" "}{translate("还没有任务。粘贴链接后点「解析」确认，或上传种子文件开始下载。")}{" "}</p>
          )}

          <ul className="divide-y divide-border">
            {tasks.map((task) => (
              <li key={task.id} data-testid={`collect-task-${task.id}`} className="px-5 py-2.5">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="truncate text-xs" title={task.title ?? task.url}>
                        {task.title ?? task.video_id ?? task.url ?? task.file_name}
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
                        kindLabel(task),
                        task.file_name,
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
                      <>
                        <p
                          className="mt-1 line-clamp-2 break-all text-[11px] text-destructive"
                          title={task.error}
                        >
                          {task.error}
                        </p>
                        {timeoutTip(task.error) && (
                          <p className="mt-0.5 text-[11px] text-amber-600">
                            {timeoutTip(task.error)}
                          </p>
                        )}
                      </>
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
