import { translate } from "@/i18n";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  Circle,
  ListVideo,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { Switch } from "@hdm/ui/components/switch";
import { toast } from "@hdm/ui/components/toast";
import { subscriptionsApi } from "@/api/assets";
import { useLibraries, useResolvedLibraryId } from "@/api/useCurrentLibrary";
import type {
  CollectQuality,
  CreateSubscribeRequest,
  LiveSessionDTO,
  SubscribeKind,
  SubscribeTargetDTO,
} from "@/api/types";
import { describeError } from "@/lib/errors";
import { settingNumber } from "@/pages/settings/defaults";
import { useSettings } from "@/pages/settings/useSettings";

const QUALITY_OPTIONS: { value: CollectQuality; label: string }[] = [
  { value: "best", label: translate("最高可用") },
  { value: "p1080", label: "1080P" },
  { value: "p720", label: "720P" },
  { value: "audio", label: translate("仅音频") },
];

/**
 * 直播间录制优先级范围：与服务端 `watch::PRIORITY_MIN` / `PRIORITY_MAX` 保持一致。
 * 数值越大越优先拿到并发空位；只影响排队任务谁先开跑，不会抢占已在录制的直播。
 */
const PRIORITY_MIN = -100;
const PRIORITY_MAX = 100;

const PRIORITY_HINT = translate("任务按优先级从高到低领取并发空位，不抢占正在录制的任务");

const SUBSCRIPTIONS_KEY = ["collect", "subscriptions"];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地时区 `MM-DD HH:mm`；无效时间返回空串。 */
function formatShortTime(iso?: string | null): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatInterval(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) {
    return translate("{{p0}} 小时", { p0: seconds / 3600 });
  }
  if (seconds >= 60) {
    return translate("{{p0}} 分钟", { p0: Math.round(seconds / 60) });
  }
  return translate("{{p0}} 秒", { p0: seconds });
}

function addFormError(error: string | null) {
  return error ? (
    <p className="text-[11px] text-destructive" data-testid="subscribe-form-error">
      {error}
    </p>
  ) : null;
}

/**
 * 采集模块的列表页内容：播放列表订阅 / 直播间监听（由 kind 决定）。
 *
 * 列表每 15 秒轮询一次，新条目触发的下载任务由 SSE 写进采集页任务列表；
 * 检查是同步解析（可能数秒），按钮上单独给 pending 态。
 */
export function WatchPanel({ kind }: { kind: SubscribeKind }) {
  const queryClient = useQueryClient();
  const librariesQuery = useLibraries();
  const resolvedId = useResolvedLibraryId();
  const targetLibraryId =
    resolvedId ??
    librariesQuery.data?.current_id ??
    librariesQuery.data?.libraries[0]?.id ??
    null;
  const [url, setUrl] = useState("");
  const [intervalText, setIntervalText] = useState("");
  const [quality, setQuality] = useState<CollectQuality>("best");
  const [priorityText, setPriorityText] = useState("0");
  const [showOptions, setShowOptions] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // 留空时使用设置页「订阅检查间隔」配置的默认值；这里只作占位提示。
  const settingsQuery = useSettings();
  const defaultInterval = settingNumber(
    settingsQuery.data?.values,
    kind === "live"
      ? "collect.live_interval_seconds"
      : "collect.playlist_interval_seconds",
  );

  const listQuery = useQuery({
    queryKey: SUBSCRIPTIONS_KEY,
    queryFn: () => subscriptionsApi.list(),
    refetchInterval: 15_000,
  });

  const all = listQuery.data ?? [];
  const items = all.filter((item) => item.kind === kind);

  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: SUBSCRIPTIONS_KEY });
    // 检查可能入队新任务（播放列表新条目 / 直播开播录制）。
    await queryClient.invalidateQueries({ queryKey: ["collect", "tasks"] });
  };

  const createMutation = useMutation({
    mutationFn: (request: CreateSubscribeRequest) => subscriptionsApi.create(request),
    onSuccess: async () => {
      setUrl("");
      setIntervalText("");
      setQuality("best");
      setPriorityText("0");
      setFormError(null);
      toast.add({
        title: translate("已添加订阅"),
        description: translate("正在后台检查，结果会显示在列表中"),
        type: "success",
      });
      await refreshAll();
    },
    onError: (cause) => setFormError(describeError(cause)),
  });

  const toggleMutation = useMutation({
    mutationFn: (payload: { id: string; enabled: boolean }) =>
      subscriptionsApi.setEnabled(payload.id, payload.enabled),
    onMutate: async ({ id, enabled }) => {
      await queryClient.cancelQueries({ queryKey: SUBSCRIPTIONS_KEY });
      const previous = queryClient.getQueryData<SubscribeTargetDTO[]>(SUBSCRIPTIONS_KEY);
      queryClient.setQueryData<SubscribeTargetDTO[]>(SUBSCRIPTIONS_KEY, (current) =>
        current?.map((item) => (item.id === id ? { ...item, enabled } : item)),
      );
      return { previous };
    },
    onError: (cause, _payload, context) => {
      if (context?.previous) {
        queryClient.setQueryData(SUBSCRIPTIONS_KEY, context.previous);
      }
      toast.add({
        title: translate("操作失败"),
        description: describeError(cause),
        type: "error",
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: SUBSCRIPTIONS_KEY }),
  });

  const checkMutation = useMutation({
    mutationFn: (id: string) => subscriptionsApi.check(id),
    onSuccess: async (target) => {
      if (target.kind === "live" && target.is_recording) {
        toast.add({ title: translate("直播间正在录制"), type: "success" });
      } else if (target.kind === "live" && target.is_live) {
        toast.add({ title: translate("直播间正在直播"), type: "success" });
      } else {
        toast.add({ title: translate("检查完成"), type: "success" });
      }
      await refreshAll();
    },
    onError: (cause) =>
      toast.add({
        title: translate("检查失败"),
        description: describeError(cause),
        type: "error",
      }),
  });

  const recordMutation = useMutation({
    mutationFn: (id: string) => subscriptionsApi.record(id),
    onSuccess: async (target) => {
      toast.add({
        title: target.is_recording
          ? translate("已开始录制")
          : translate("直播间正在直播"),
        type: "success",
      });
      await refreshAll();
    },
    onError: (cause) =>
      toast.add({
        title: translate("开始录制失败"),
        description: describeError(cause),
        type: "error",
      }),
  });

  const priorityMutation = useMutation({
    mutationFn: (payload: { id: string; priority: number }) =>
      subscriptionsApi.setPriority(payload.id, payload.priority),
    onMutate: async ({ id, priority }) => {
      await queryClient.cancelQueries({ queryKey: SUBSCRIPTIONS_KEY });
      const previous = queryClient.getQueryData<SubscribeTargetDTO[]>(SUBSCRIPTIONS_KEY);
      queryClient.setQueryData<SubscribeTargetDTO[]>(SUBSCRIPTIONS_KEY, (current) =>
        current?.map((item) => (item.id === id ? { ...item, priority } : item)),
      );
      return { previous };
    },
    onSuccess: () => {
      toast.add({ title: translate("优先级已更新"), type: "success" });
    },
    onError: (cause, _payload, context) => {
      if (context?.previous) {
        queryClient.setQueryData(SUBSCRIPTIONS_KEY, context.previous);
      }
      toast.add({
        title: translate("优先级更新失败"),
        description: describeError(cause),
        type: "error",
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: SUBSCRIPTIONS_KEY }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => subscriptionsApi.remove(id),
    onSuccess: async () => {
      setConfirmingId(null);
      setExpandedId((current) => (current === confirmingId ? null : current));
      toast.add({ title: translate("已删除订阅"), type: "success" });
      await refreshAll();
    },
    onError: (cause) =>
      toast.add({
        title: translate("删除失败"),
        description: describeError(cause),
        type: "error",
      }),
  });

  const submit = () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setFormError(translate("先粘贴链接"));
      return;
    }
    let intervalSeconds: number | undefined;
    const rawInterval = intervalText.trim();
    if (rawInterval) {
      const parsed = Number(rawInterval);
      if (!Number.isInteger(parsed) || parsed < 60) {
        setFormError(translate("检查间隔需为不小于 60 的整数秒"));
        return;
      }
      intervalSeconds = parsed;
    }
    let priorityValue = 0;
    if (kind === "live") {
      const rawPriority = priorityText.trim();
      const parsedPriority = Number(rawPriority === "" ? "0" : rawPriority);
      if (
        !Number.isInteger(parsedPriority) ||
        parsedPriority < PRIORITY_MIN ||
        parsedPriority > PRIORITY_MAX
      ) {
        setFormError(
          translate("优先级需为 {{p0}} 到 {{p1}} 之间的整数", {
            p0: PRIORITY_MIN,
            p1: PRIORITY_MAX,
          }),
        );
        return;
      }
      priorityValue = parsedPriority;
    }
    setFormError(null);
    const request: CreateSubscribeRequest = {
      kind,
      url: trimmed,
      library_id: targetLibraryId ?? undefined,
      quality_id: quality,
      headers: [],
      interval_seconds: intervalSeconds,
      priority: kind === "live" ? priorityValue : undefined,
    };
    createMutation.mutate(request);
  };

  const createPending = createMutation.isPending;
  const refreshPending = listQuery.isFetching && !listQuery.isLoading;

  const isLiveKind = kind === "live";

  return (
    <section
      aria-label={isLiveKind ? translate("直播间列表") : translate("播放列表订阅")}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="watch-panel"
    >
      {/* ---------- 标题 + 手动刷新 ---------- */}
      <div className="flex items-center gap-2 border-b border-border/70 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight">
            {isLiveKind ? translate("直播间列表") : translate("播放列表订阅")}
            <span className="rounded-full bg-muted px-1.5 text-[10px] font-normal text-muted-foreground">
              {items.length}
            </span>
          </h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {isLiveKind
              ? translate("粘贴直播间链接，开播后自动录制")
              : translate("粘贴播放列表链接添加订阅，有新内容会自动下载")}
          </p>
        </div>
        <button
          type="button"
          aria-label={translate("刷新列表")}
          title={translate("刷新列表")}
          onClick={() => void listQuery.refetch()}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          data-testid="watch-refresh"
        >
          <RefreshCw className={`size-3.5 ${refreshPending ? "animate-spin" : ""}`} aria-hidden />
        </button>
      </div>

      {/* ---------- 添加订阅 ---------- */}
      <div className="space-y-2 border-b border-border/70 px-3 py-2.5">
        <div className="flex h-9 items-center gap-1.5 rounded-full border border-input bg-card px-3 shadow-sm transition-[border-color,box-shadow] focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/20">
          <Plus className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                submit();
              }
            }}
            placeholder={
              isLiveKind
                ? translate("粘贴直播间链接，开播后自动录制")
                : translate("粘贴播放列表 / 频道 / UP 主空间链接")
            }
            aria-label={isLiveKind ? translate("直播间链接") : translate("播放列表链接")}
            data-testid="subscribe-url-input"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
          {url && (
            <button
              type="button"
              aria-label={translate("清空链接")}
              onClick={() => setUrl("")}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-expanded={showOptions}
            onClick={() => setShowOptions((value) => !value)}
            className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            data-testid="subscribe-options-toggle"
          >
            {showOptions ? (
              <ChevronDown className="size-3" aria-hidden />
            ) : (
              <ChevronRight className="size-3" aria-hidden />
            )}
            {translate("选项")}
          </button>
          <Button
            type="button"
            size="sm"
            className="h-7 rounded-full px-3.5 text-xs"
            disabled={createPending || !url.trim()}
            onClick={submit}
            data-testid="subscribe-add"
          >
            {createPending ? translate("添加并检查中…") : translate("添加订阅")}
          </Button>
        </div>

        {showOptions && (
          <div className="grid grid-cols-2 gap-2 pt-0.5">
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              {translate("检查间隔（秒）")}
              <input
                value={intervalText}
                onChange={(event) => setIntervalText(event.target.value)}
                inputMode="numeric"
                placeholder={String(defaultInterval)}
                data-testid="subscribe-interval-input"
                className="h-7 rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-emerald-500/60"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              {translate("清晰度")}
              <select
                value={quality}
                onChange={(event) => setQuality(event.target.value as CollectQuality)}
                data-testid="subscribe-quality-select"
                className="h-7 rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-emerald-500/60"
              >
                {QUALITY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {isLiveKind && (
              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground" title={PRIORITY_HINT}>
                {translate("录制优先级")}
                <input
                  type="number"
                  inputMode="numeric"
                  min={PRIORITY_MIN}
                  max={PRIORITY_MAX}
                  step={1}
                  value={priorityText}
                  onChange={(event) => setPriorityText(event.target.value)}
                  placeholder="0"
                  data-testid="subscribe-priority-input"
                  className="h-7 w-20 rounded-md border border-input bg-card px-2 text-xs text-foreground outline-none focus:border-emerald-500/60"
                />
              </label>
            )}
          </div>
        )}

        {addFormError(formError)}
      </div>

      {/* ---------- 订阅列表 ---------- */}
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="watch-list">
        {listQuery.isLoading && (
          <p className="px-4 py-6 text-center text-[11px] text-muted-foreground">
            {translate("加载中…")}
          </p>
        )}

        {listQuery.isError && (
          <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
            <p className="break-all text-[11px] text-destructive">
              {describeError(listQuery.error)}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void listQuery.refetch()}
            >
              {translate("重试")}
            </Button>
          </div>
        )}

        {!listQuery.isLoading && !listQuery.isError && items.length === 0 && (
          <div className="px-5 py-8 text-center text-[11px] leading-relaxed text-muted-foreground">
            {isLiveKind ? (
              <>
                <p>{translate("还没有直播间")}</p>
                <p className="mt-1">
                  {translate("粘贴直播间链接添加订阅，开播后自动开始录制")}
                </p>
              </>
            ) : (
              <>
                <p>{translate("还没有播放列表订阅")}</p>
                <p className="mt-1">
                  {translate("粘贴播放列表链接添加订阅，有新内容会自动下载")}
                </p>
              </>
            )}
          </div>
        )}

        {items.length > 0 && (
          <ul className="divide-y divide-border/70">
            {items.map((target) => (
              <SubscriptionItem
                key={target.id}
                target={target}
                checking={checkMutation.isPending && checkMutation.variables === target.id}
                recording={recordMutation.isPending && recordMutation.variables === target.id}
                toggling={toggleMutation.isPending && toggleMutation.variables?.id === target.id}
                priorityBusy={
                  priorityMutation.isPending && priorityMutation.variables?.id === target.id
                }
                confirming={confirmingId === target.id}
                deleting={deleteMutation.isPending && deleteMutation.variables === target.id}
                expanded={expandedId === target.id}
                onToggle={(enabled) => toggleMutation.mutate({ id: target.id, enabled })}
                onChangePriority={(nextPriority) =>
                  priorityMutation.mutate({ id: target.id, priority: nextPriority })
                }
                onCheck={() => checkMutation.mutate(target.id)}
                onRecord={() => recordMutation.mutate(target.id)}
                onAskDelete={() => setConfirmingId(target.id)}
                onCancelDelete={() => setConfirmingId(null)}
                onConfirmDelete={() => deleteMutation.mutate(target.id)}
                onToggleSessions={() =>
                  setExpandedId((current) => (current === target.id ? null : target.id))
                }
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/**
 * 列表内的优先级输入：失焦 / 回车时提交，非法值回退；Escape 撤销输入。
 * 父级用 `key={id}:{priority}` 重挂载来同步外部值（乐观更新 / 回滚 / 轮询）。
 */
function PriorityInput({
  value,
  disabled,
  testId,
  onCommit,
}: {
  value: number;
  disabled: boolean;
  testId: string;
  onCommit: (priority: number) => void;
}) {
  const [text, setText] = useState(String(value));

  const commit = () => {
    const trimmed = text.trim();
    const parsed = Number(trimmed === "" ? String(value) : trimmed);
    if (!Number.isInteger(parsed) || parsed < PRIORITY_MIN || parsed > PRIORITY_MAX) {
      setText(String(value));
      return;
    }
    if (parsed !== value) {
      onCommit(parsed);
    }
  };

  return (
    <input
      type="number"
      inputMode="numeric"
      min={PRIORITY_MIN}
      max={PRIORITY_MAX}
      step={1}
      value={text}
      disabled={disabled}
      aria-label={translate("录制优先级")}
      data-testid={testId}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setText(String(value));
        }
      }}
      className="h-5 w-14 rounded border border-input bg-card px-1 text-[10px] text-foreground outline-none focus:border-emerald-500/60 disabled:opacity-60"
    />
  );
}

function SubscriptionItem({
  target,
  checking,
  recording,
  toggling,
  priorityBusy,
  confirming,
  deleting,
  expanded,
  onToggle,
  onChangePriority,
  onCheck,
  onRecord,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
  onToggleSessions,
}: {
  target: SubscribeTargetDTO;
  checking: boolean;
  recording: boolean;
  toggling: boolean;
  priorityBusy: boolean;
  confirming: boolean;
  deleting: boolean;
  expanded: boolean;
  onToggle: (enabled: boolean) => void;
  onChangePriority: (priority: number) => void;
  onCheck: () => void;
  onRecord: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onToggleSessions: () => void;
}) {
  const title = target.title?.trim() || target.source_url;
  const isLive = target.kind === "live";

  return (
    <li
      className={`px-4 py-3 transition-opacity ${target.enabled ? "" : "opacity-60"}`}
      data-testid={`subscribe-item-${target.id}`}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 truncate text-xs font-medium" title={title}>
          {title}
        </p>
        <Switch
          checked={target.enabled}
          disabled={toggling}
          aria-label={translate("启用订阅")}
          data-testid={`subscribe-toggle-${target.id}`}
          onCheckedChange={(checked) => onToggle(checked)}
        />
      </div>

      {target.title?.trim() && (
        <p
          className="mt-0.5 truncate text-[11px] text-muted-foreground"
          title={target.source_url}
        >
          {target.source_url}
        </p>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        {isLive && (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] ${
              target.is_live
                ? "bg-red-500/10 font-medium text-red-600"
                : "bg-muted text-muted-foreground"
            }`}
            data-testid={`subscribe-live-state-${target.id}`}
          >
            {target.is_live && (
              <span className="size-1.5 animate-pulse rounded-full bg-red-500" aria-hidden />
            )}
            {target.is_live ? translate("直播中") : translate("未开播")}
          </span>
        )}
        {isLive && target.is_recording && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-1.5 py-px text-[10px] font-medium text-red-600"
            data-testid={`subscribe-recording-state-${target.id}`}
          >
            <span className="size-1.5 animate-pulse rounded-full bg-red-500" aria-hidden />
            {translate("录制中")}
          </span>
        )}
        {isLive && target.is_live && !target.is_recording && target.current_session_id && (
          <span
            className="rounded-full bg-muted px-1.5 py-px text-[10px] text-muted-foreground"
            data-testid={`subscribe-recording-state-${target.id}`}
          >
            {target.user_stopped ? translate("已停录") : translate("待录制")}
          </span>
        )}
        <span>{target.resolver_id}</span>
        <span>{translate("每 {{p0}} 检查", { p0: formatInterval(target.interval_seconds) })}</span>
        {isLive && (
          <label className="inline-flex items-center gap-1" title={PRIORITY_HINT}>
            <span>{translate("优先级")}</span>
            <PriorityInput
              key={`${target.id}:${target.priority}`}
              value={target.priority}
              disabled={priorityBusy}
              testId={`subscribe-priority-${target.id}`}
              onCommit={onChangePriority}
            />
          </label>
        )}
        {isLive ? (
          <span>{translate("场次 {{p0}}", { p0: target.session_count })}</span>
        ) : (
          <>
            <span>{translate("已发现 {{p0}}", { p0: target.total_entries })}</span>
            <span>{translate("已入队 {{p0}}", { p0: target.queued_entries })}</span>
            {target.failed_entries > 0 && (
              <span className="text-amber-600">
                {translate("失败 {{p0}}", { p0: target.failed_entries })}
              </span>
            )}
          </>
        )}
      </div>

      <p className="mt-1 text-[11px] text-muted-foreground">
        {target.last_checked_at
          ? translate("上次检查 {{p0}}", { p0: formatShortTime(target.last_checked_at) })
          : translate("尚未检查")}
        {target.consecutive_failures > 0 && (
          <span className="text-amber-600">
            {" · "}
            {translate("连续失败 {{p0}} 次", { p0: target.consecutive_failures })}
          </span>
        )}
      </p>

      {target.last_error && (
        <p
          className="mt-1 line-clamp-2 break-all text-[11px] text-destructive"
          title={target.last_error}
          data-testid={`subscribe-error-${target.id}`}
        >
          {target.last_error}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-6 rounded-full px-2 text-[11px]"
          disabled={checking || deleting}
          onClick={onCheck}
          data-testid={`subscribe-check-${target.id}`}
        >
          <RefreshCw className={`size-3 ${checking ? "animate-spin" : ""}`} aria-hidden />
          {checking ? translate("检查中…") : translate("立即检查")}
        </Button>
        {isLive && target.is_live && !target.is_recording && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 rounded-full px-2 text-[11px]"
            disabled={checking || recording || deleting}
            onClick={onRecord}
            data-testid={`subscribe-record-${target.id}`}
          >
            <Circle className={`size-3 ${recording ? "animate-pulse" : ""}`} aria-hidden />
            {recording ? translate("开始录制中…") : translate("开始录制")}
          </Button>
        )}
        {isLive && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 rounded-full px-2 text-[11px]"
            aria-expanded={expanded}
            onClick={onToggleSessions}
            data-testid={`subscribe-sessions-toggle-${target.id}`}
          >
            <ListVideo className="size-3" aria-hidden />
            {expanded ? translate("收起场次") : translate("查看场次")}
          </Button>
        )}

        <span className="flex-1" />

        {confirming ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-6 rounded-full px-2 text-[11px]"
              disabled={deleting}
              onClick={onConfirmDelete}
              data-testid={`subscribe-delete-confirm-${target.id}`}
            >
              {deleting ? translate("删除中…") : translate("确认删除")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 rounded-full px-2 text-[11px]"
              disabled={deleting}
              onClick={onCancelDelete}
            >
              {translate("取消")}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="size-6 rounded-full p-0 text-destructive hover:bg-destructive/10"
            aria-label={translate("删除订阅")}
            title={translate("删除订阅")}
            disabled={checking}
            onClick={onAskDelete}
            data-testid={`subscribe-delete-${target.id}`}
          >
            <Trash2 className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>

      {isLive && expanded && <LiveSessions targetId={target.id} />}
    </li>
  );
}

function sessionIsRecording(session: LiveSessionDTO): boolean {
  if (session.status !== "recording" || session.user_stopped) {
    return false;
  }
  return (
    session.task_state === "queued" ||
    session.task_state === "preparing" ||
    session.task_state === "downloading"
  );
}

function sessionStatusLabel(session: LiveSessionDTO): string {
  if (session.status === "ended") {
    return translate("已结束");
  }
  if (sessionIsRecording(session)) {
    return translate("录制中");
  }
  if (session.status === "recording") {
    return session.user_stopped ? translate("已停录") : translate("待录制");
  }
  return session.status;
}

/** 直播间历史场次：展开时才拉取，避免列表轮询逐个查。 */
function LiveSessions({ targetId }: { targetId: string }) {
  const sessionsQuery = useQuery({
    queryKey: ["collect", "subscription", targetId, "sessions"],
    queryFn: () => subscriptionsApi.sessions(targetId),
  });
  const sessions = sessionsQuery.data ?? [];

  return (
    <div
      className="mt-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2"
      data-testid={`subscribe-sessions-${targetId}`}
    >
      {sessionsQuery.isLoading && (
        <p className="text-[11px] text-muted-foreground">{translate("加载中…")}</p>
      )}
      {sessionsQuery.isError && (
        <p className="break-all text-[11px] text-destructive">
          {describeError(sessionsQuery.error)}
        </p>
      )}
      {!sessionsQuery.isLoading && !sessionsQuery.isError && sessions.length === 0 && (
        <p className="text-[11px] text-muted-foreground">{translate("暂无场次记录")}</p>
      )}
      {sessions.length > 0 && (
        <ul className="space-y-1.5">
          {sessions.map((session) => (
            <li key={session.id} className="text-[11px]" data-testid={`live-session-${session.id}`}>
              <div className="flex items-center gap-1.5">
                <span
                  className={`shrink-0 rounded-full px-1.5 py-px text-[10px] ${
                    sessionIsRecording(session)
                      ? "bg-red-500/10 font-medium text-red-600"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {sessionStatusLabel(session)}
                </span>
                <span className="min-w-0 flex-1 truncate" title={session.title ?? session.session_key}>
                  {session.title?.trim() || session.session_key}
                </span>
              </div>
              <p className="mt-0.5 text-muted-foreground">
                {formatShortTime(session.started_at)}
                {session.ended_at ? ` – ${formatShortTime(session.ended_at)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
