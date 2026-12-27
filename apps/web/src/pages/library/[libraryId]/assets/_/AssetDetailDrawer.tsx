import { translate } from "@/i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  LayoutGrid,
  Loader2,
  MousePointerClick,
  Star,
  Trash2,
  X,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@hdm/ui/components/alert-dialog";
import { Button } from "@hdm/ui/components/button";
import { PreviewBody, resolvePreview, type PreviewAsset } from "@hdm/preview";
import { assetsApi, boardsApi, tagsApi } from "@/api/assets";
import type { AssetDTO, TagDTO } from "@/api/types";
import { FileIcon } from "@/components/FileIcon";
import { AssetPlayer, type SeekRequest } from "@assets/_/AssetPlayer";
import { ClipMarkdown } from "@assets/_/ClipMarkdown";
import { useAsset } from "@assets/_/hooks";
import { toPreviewAsset } from "@assets/_/previewAsset";
import { TagPicker } from "@assets/_/tags/TagPicker";
import { isDesktop, openPath, revealPath } from "@/lib/desktop";
import { describeError } from "@/lib/errors";
import { useAssetsPaths } from "@assets/_paths";
import { formatBytes, formatDate, formatDuration } from "@/lib/format";

const STATUS_OPTIONS = [
  { value: 0, label: translate("未使用") },
  { value: 1, label: translate("已使用") },
  { value: 2, label: translate("已导出") },
];

interface AssetDetailDrawerProps {
  /** null 表示关闭。 */
  assetId: string | null;
  /** 当前列表顺序，用来做 ←/→ 切换。 */
  orderedIds: string[];
  onNavigate: (id: string) => void;
  onClose: () => void;
  baseUrl?: string;
  tags: TagDTO[];
  /** 以当前素材找相似（G2）。 */
  onFindSimilar?: (assetId: string) => void;
  /** 字幕检索命中后要跳转的时间点（迭代 21）。 */
  seek?: SeekRequest | null;
}

function MetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-1 text-[11px] leading-5">
      <span className="w-[68px] shrink-0 text-muted-foreground/80">{label}</span>
      <span className="min-w-0 flex-1 break-all">{children}</span>
    </div>
  );
}

const STAR_VALUES = [1, 2, 3, 4, 5];

/** 1–5 星评分。点同一颗星 = 清除（与服务端「0 表示清除」一致）。 */
function RatingStars({
  value,
  disabled,
  onChange,
}: {
  value: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={translate("评分")}>
      {STAR_VALUES.map((star) => {
        const active = star <= value;
        return (
          <button
            key={star}
            type="button"
            data-testid={`asset-rating-${star}`}
            aria-label={translate("{{p0}} 星", { p0: star })}
            aria-pressed={active}
            title={active ? translate("点同一颗星可清除评分") : translate("打 {{p0}} 星", { p0: star })}
            disabled={disabled}
            onClick={() => onChange(star === value ? 0 : star)}
            className="p-0.5 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            <Star
              className={active ? "size-4 fill-amber-400 text-amber-500" : "size-4"}
              aria-hidden
            />
          </button>
        );
      })}
      {value > 0 ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(0)}
          className="ml-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          {" "}{translate("清除")}{" "}</button>
      ) : (
        <span className="ml-1 text-[11px] text-muted-foreground">{translate("未评分")}</span>
      )}
    </div>
  );
}

/** 来源链接只认 http(s)：与服务端 `normalize_source_url` 同规则，先拦一道再发请求。 */
function isHttpUrl(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://");
}

/** 声道数 → 人话。 */
function channelLabel(channels: number): string {
  if (channels === 1) {
    return translate("单声道");
  }
  if (channels === 2) {
    return translate("立体声");
  }
  return translate("{{p0}} 声道", { p0: channels });
}

/** 详情抽屉：大图 + 元数据 + 标签 + 状态/来源 + 定位文件。 */
export function AssetDetailDrawer({
  assetId,
  orderedIds,
  onNavigate,
  onClose,
  baseUrl,
  tags,
  onFindSimilar,
  seek,
}: AssetDetailDrawerProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const asset = useAsset(assetId);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [sourceDraft, setSourceDraft] = useState("");
  const [sourceUrlDraft, setSourceUrlDraft] = useState("");
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 转写的缺依赖提示（no_tool / no_model）或服务端补充说明。 */
  const [transcribeHint, setTranscribeHint] = useState<string | null>(null);

  const subtitleTracks = useQuery({
    queryKey: ["subtitles", assetId],
    queryFn: () => assetsApi.subtitles(assetId as string),
    enabled: Boolean(assetId),
  });

  const boardRefs = useQuery({
    queryKey: ["asset-board-refs", assetId],
    queryFn: () => boardsApi.assetRefs(assetId as string),
    enabled: Boolean(assetId),
  });

  const transcribeStatus = useQuery({
    queryKey: ["subtitles", "transcribe", assetId],
    queryFn: ({ signal }) => assetsApi.transcribeStatus(assetId as string, signal),
    enabled: Boolean(assetId),
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === "pending" || state === "running" ? 2000 : false;
    },
    retry: false,
  });

  const current: AssetDTO | undefined = asset.data;
  const availableTags = tags.filter(
    (tag) => !(current?.tags ?? []).some((owned) => owned.id === tag.id),
  );

  // 换素材时重置派生状态：渲染期同步比 effect 少一轮渲染，也不会闪旧图。
  const [loadedId, setLoadedId] = useState(assetId);
  if (loadedId !== assetId) {
    setLoadedId(assetId);
    setPreviewFailed(false);
    setError(null);
    setConfirmDelete(false);
    setTranscribeHint(null);
    setSourceDraft(current?.platform_source ?? "");
    setSourceUrlDraft(current?.source_url ?? "");
    setDescriptionDraft(current?.description ?? "");
  }

  // 详情异步回来后同步草稿：按素材 id 对齐一次，避免重渲染覆盖用户正在编辑的内容。
  const [draftAssetId, setDraftAssetId] = useState<string | null>(null);
  if (current && current.id === assetId && draftAssetId !== assetId) {
    setDraftAssetId(assetId);
    setSourceDraft(current.platform_source ?? "");
    setSourceUrlDraft(current.source_url ?? "");
    setDescriptionDraft(current.description ?? "");
  }

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["assets"] });
  };

  const attachMutation = useMutation({
    mutationFn: (tagIds: string[]) => tagsApi.attach(assetId as string, tagIds),
    onSuccess: refresh,
    onError: (cause) => setError(describeError(cause)),
  });

  const detachMutation = useMutation({
    mutationFn: (tagId: string) => tagsApi.detach(assetId as string, tagId),
    onSuccess: refresh,
    onError: (cause) => setError(describeError(cause)),
  });

  const updateMutation = useMutation({
    mutationFn: (patch: {
      usage_status?: number;
      platform_source?: string;
      description?: string;
      source_url?: string;
      rating?: number;
    }) => assetsApi.update(assetId as string, patch),
    onSuccess: refresh,
    onError: (cause) => setError(describeError(cause)),
  });

  const fetchSubtitleMutation = useMutation({
    mutationFn: () => assetsApi.fetchSubtitles(assetId as string),
    onSuccess: (result) => {
      if (result.status === "none") {
        setError(translate("原站这个视频没有字幕；可以点「本地转写」用本地模型生成。"));
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["subtitles", assetId] });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  /** 本地 whisper 转写：只入队，状态靠下面的轮询跟进（迭代 22 / D-069）。 */
  const transcribeMutation = useMutation({
    mutationFn: () => assetsApi.transcribeSubtitles(assetId as string),
    onSuccess: (result) => {
      setError(null);
      setTranscribeHint(result.message ?? null);
      void transcribeStatus.refetch();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const deleteMutation = useMutation({
    mutationFn: () => assetsApi.remove(assetId as string),
    onSuccess: () => {
      setConfirmDelete(false);
      refresh();
      onClose();
    },
    onError: (cause) => {
      setConfirmDelete(false);
      setError(describeError(cause));
    },
  });

  // 转写完成后字幕轨才出现；按 state / finished_at 变化触发，别让 2s 轮询反复刷列表。
  useEffect(() => {
    if (transcribeStatus.data?.state === "done") {
      void queryClient.invalidateQueries({ queryKey: ["subtitles", assetId] });
    }
  }, [
    transcribeStatus.data?.state,
    transcribeStatus.data?.finished_at,
    assetId,
    queryClient,
  ]);

  const index = assetId ? orderedIds.indexOf(assetId) : -1;
  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < orderedIds.length - 1;

  // ←/→ 切换上一张/下一张；焦点在输入框里时不抢方向键。
  useEffect(() => {
    if (!assetId) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (event.key === "ArrowLeft" && hasPrev) {
        onNavigate(orderedIds[index - 1]);
      }
      if (event.key === "ArrowRight" && hasNext) {
        onNavigate(orderedIds[index + 1]);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [assetId, hasNext, hasPrev, index, onNavigate, orderedIds]);

  // 链接 / 摘录也是素材，只是没有文件：预览区与元数据都按种类换一套。
  const kind = current?.kind ?? "file";
  // 剪藏 = 有正文的链接素材：预览区直接渲染 markdown，而不是只显示网址。
  const isClip = kind === "link" && Boolean(current?.content);
  const extension = (current?.extension ?? "").toLowerCase();

  // 侧栏预览复用双击预览的判定与 viewer：同一份格式清单，不再各写一套。
  const previewAsset = useMemo(
    () => (current && baseUrl ? toPreviewAsset(current, baseUrl) : null),
    [current, baseUrl],
  );
  const previewDescriptor = useMemo(
    () => (previewAsset ? resolvePreview(previewAsset) : null),
    [previewAsset],
  );
  const openPreviewExternal = useCallback(
    (preview: PreviewAsset) => {
      if (!current) {
        return;
      }
      if ((current.kind ?? "file") === "link") {
        window.open(current.file_path, "_blank", "noreferrer");
        return;
      }
      void openPath(current.file_path).then((opened) => {
        if (!opened) {
          window.open(preview.url, "_blank", "noreferrer");
        }
      });
    },
    [current],
  );

  const playable =
    Boolean(current?.mime_type?.startsWith("video/") || current?.mime_type?.startsWith("audio/")) ||
    ["mp4", "webm", "mkv", "mov", "avi", "m4v", "mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"].includes(
      extension,
    );
  const track = subtitleTracks.data?.[0];
  const transcribeState = transcribeStatus.data?.state ?? "none";
  const isTranscribing = transcribeState === "pending" || transcribeState === "running";
  const transcribeLabel =
    transcribeState === "pending"
      ? translate("排队中…")
      : transcribeState === "running"
        ? translate("正在本地转写（几分钟，取决于时长）…")
        : transcribeState === "done"
          ? translate("已完成（字幕已生成）")
          : transcribeState === "failed"
            ? translate("失败：{{p0}}", { p0: transcribeStatus.data?.error ?? translate("未知原因") })
            : translate("未转写");

  const kindLabel = kind === "file" ? translate("文件") : kind === "link" ? (isClip ? translate("剪藏") : translate("链接")) : translate("摘录");

  return (
    <>
      <aside className="flex h-full min-h-0 w-full flex-col bg-card">
        {!assetId ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
            <div className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground/50">
              <MousePointerClick className="size-5" aria-hidden />
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium">{translate("未选择素材")}</p>
              <p className="text-[11px] leading-4 text-muted-foreground">
                {" "}{translate("点网格里的任意一张查看大图、元数据与标签；选中后可用 ← → 连续切换。")}{" "}</p>
            </div>
          </div>
        ) : !current ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="size-5 animate-spin" aria-hidden />
            <p className="text-[11px]">{translate("加载详情…")}</p>
          </div>
        ) : (
          <>
            <header className="flex h-[60px] shrink-0 items-center gap-1 border-b border-border px-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold leading-tight">{current.file_name}</p>
                <p className="mt-0.5 truncate text-[10px] leading-tight text-muted-foreground">
                  {index >= 0 ? `${index + 1} / ${orderedIds.length}` : translate("素材详情")} · {kindLabel}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={translate("上一张")}
                  disabled={!hasPrev}
                  onClick={() => hasPrev && onNavigate(orderedIds[index - 1])}
                >
                  <ChevronLeft className="size-4" aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={translate("下一张")}
                  disabled={!hasNext}
                  onClick={() => hasNext && onNavigate(orderedIds[index + 1])}
                >
                  <ChevronRight className="size-4" aria-hidden />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={translate("关闭详情")} onClick={onClose}>
                  <X className="size-4" aria-hidden />
                </Button>
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="px-3.5 pt-3.5">
                <div
                  className={`relative flex items-center justify-center overflow-hidden rounded-xl border border-border/70 ${
                    previewAsset && !isClip ? "bg-neutral-950" : "bg-muted/50"
                  } ${isClip ? "h-72" : "h-52"}`}
                >
                  {current && isClip ? (
                    <div className="h-full w-full overflow-y-auto p-4 text-left">
                      <ClipMarkdown markdown={current.content ?? ""} baseUrl={baseUrl ?? null} />
                    </div>
                  ) : current && baseUrl && playable ? (
                    <AssetPlayer asset={current} baseUrl={baseUrl} seek={seek ?? null} />
                  ) : previewAsset ? (
                    <PreviewBody
                      asset={previewAsset}
                      descriptor={previewDescriptor}
                      failed={previewFailed}
                      onFail={() => setPreviewFailed(true)}
                      onOpenExternal={openPreviewExternal}
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-muted-foreground">
                      <FileIcon asset={current} className="size-12" />
                      <span className="text-[11px]">{translate("没有可预览的画面")}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-5 px-4 py-4">
              {error && <p className="text-[11px] text-destructive">{error}</p>}

              <section>
                <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">
                  {" "}{translate("元数据")}{" "}</h3>
                {kind === "file" ? (
                  <>
                    <MetaRow label={translate("路径")}>{current?.file_path ?? "—"}</MetaRow>
                    <MetaRow label={translate("存储")}>
                      {current?.storage_mode === "managed"
                        ? translate("托管在库内 · 搬库时一起走")
                        : translate("引用外部文件 · 搬库时不动")}
                    </MetaRow>
                    <MetaRow label={translate("格式")}>
                      {(current?.extension ?? translate("未知")).toUpperCase()}
                      {current?.mime_type ? ` · ${current.mime_type}` : ""}
                    </MetaRow>
                    {current?.capture_kind && (
                      <MetaRow label={translate("来源")}>
                        {current.capture_kind === "page" ? translate("整页截图") : translate("区域截图")}
                      </MetaRow>
                    )}
                    <MetaRow label={translate("大小")}>{formatBytes(current?.file_size)}</MetaRow>
                    <MetaRow label={translate("尺寸")}>
                      {current?.width && current?.height
                        ? `${current.width} × ${current.height}`
                        : "—"}
                    </MetaRow>
                    <MetaRow label={translate("时长")}>
                      {current?.duration_ms ? formatDuration(current.duration_ms) : "—"}
                    </MetaRow>
                    <MetaRow label={translate("帧率")}>
                      {current?.fps ? `${current.fps.toFixed(2)} fps` : "—"}
                    </MetaRow>
                  </>
                ) : (
                  <>
                    <MetaRow label={translate("类型")}>{kind === "link" ? translate("网页链接") : translate("摘录")}</MetaRow>
                    <MetaRow label={translate("网址")}>
                      {current?.source_url ? (
                        <a
                          href={current.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="break-all underline"
                        >
                          {current.source_url}
                        </a>
                      ) : (
                        "—"
                      )}
                    </MetaRow>
                    {current?.content ? (
                      <MetaRow label={translate("正文")}>
                        {current.content.replace(/\s/g, "").length} {" "}{translate("字")}{" "}</MetaRow>
                    ) : kind === "text" ? (
                      <MetaRow label={translate("字数")}>
                        {(current?.description ?? "").replace(/\s/g, "").length} {" "}{translate("字")}{" "}</MetaRow>
                    ) : null}
                  </>
                )}
                {current?.sample_rate ? (
                  <MetaRow label={translate("采样率")}>
                    {(current.sample_rate / 1000).toFixed(1)} kHz
                    {current.channels ? ` · ${channelLabel(current.channels)}` : ""}
                  </MetaRow>
                ) : null}
                {playable ? (
                  <>
                    <MetaRow label={translate("字幕")}>
                      <span className="flex flex-wrap items-center gap-2">
                        <span data-testid="asset-subtitle-summary">
                          {track ? translate("{{p0}} · {{p1}} 条", { p0: track.lang, p1: track.segment_count }) : translate("无")}
                        </span>
                        {current?.source_url ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            data-testid="asset-subtitle-fetch"
                            disabled={fetchSubtitleMutation.isPending}
                            onClick={() => {
                              setError(null);
                              fetchSubtitleMutation.mutate();
                            }}
                          >
                            {fetchSubtitleMutation.isPending
                              ? translate("拉取中…")
                              : track
                                ? translate("重新获取")
                                : translate("获取字幕")}
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            {" "}{translate("没有来源链接，无法回原站拉字幕")}{" "}</span>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          data-testid="asset-subtitle-transcribe"
                          disabled={transcribeMutation.isPending || isTranscribing}
                          title={translate("用本地 whisper.cpp 把音轨转成带时间轴的字幕")}
                          onClick={() => {
                            setError(null);
                            transcribeMutation.mutate();
                          }}
                        >
                          {transcribeMutation.isPending || isTranscribing
                            ? translate("转写中…")
                            : track
                              ? translate("重新转写")
                              : translate("本地转写")}
                        </Button>
                      </span>
                    </MetaRow>
                    <MetaRow label={translate("转写")}>
                      <span
                        data-testid="asset-transcribe-status"
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span>{transcribeLabel}</span>
                        {transcribeHint ? (
                          <span className="text-destructive">{transcribeHint}</span>
                        ) : null}
                      </span>
                    </MetaRow>
                  </>
                ) : null}
                <MetaRow label={translate("导入")}>{formatDate(current?.created_at)}</MetaRow>
                {current?.color_palette && current.color_palette.length > 0 && (
                  <MetaRow label={translate("主色")}>
                    <span className="flex flex-wrap items-center gap-1">
                      {current.color_palette.map((color) => (
                        <span
                          key={color}
                          title={color}
                          className="size-4 rounded border border-border/60"
                          style={{ backgroundColor: color }}
                        />
                      ))}
                      <span className="text-[11px] text-muted-foreground">
                        {current.color_dominant ?? current.color_palette[0]}
                      </span>
                    </span>
                  </MetaRow>
                )}
              </section>

              <section>
                <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">
                  {" "}{translate("评分")}{" "}</h3>
                <RatingStars
                  value={current?.rating ?? 0}
                  disabled={!current || updateMutation.isPending}
                  onChange={(next) => updateMutation.mutate({ rating: next })}
                />
              </section>

              <section>
                <div className="mb-1 flex items-center justify-between">
                  <h3 className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">{translate("标签")}</h3>
                  <TagPicker
                    tags={availableTags}
                    value={[]}
                    label={translate("添加")}
                    hint={translate("点标签立即打上；要移除点下面的 ×。")}
                    onChange={(ids) => {
                      if (ids.length > 0) {
                        attachMutation.mutate(ids);
                      }
                    }}
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {(current?.tags ?? []).length === 0 && (
                    <span className="text-[11px] text-muted-foreground">{translate("还没有标签")}</span>
                  )}
                  {(current?.tags ?? []).map((tag) => (
                    <span
                      key={tag.id}
                      className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/50 px-1.5 py-1 text-[11px]"
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{ backgroundColor: tag.color }}
                        aria-hidden
                      />
                      {tag.name}
                      <button
                        type="button"
                        aria-label={translate("移除标签 {{p0}}", { p0: tag.name })}
                        disabled={detachMutation.isPending}
                        onClick={() => detachMutation.mutate(tag.id)}
                        className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                      >
                        <X className="size-2.5" aria-hidden />
                      </button>
                    </span>
                  ))}
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">
                  {" "}{translate("描述")}{" "}</h3>
                <textarea
                  aria-label={translate("素材描述")}
                  rows={3}
                  value={descriptionDraft}
                  disabled={!current || updateMutation.isPending}
                  placeholder={translate("写一句备注，普通搜索也能搜到")}
                  onChange={(event) => setDescriptionDraft(event.target.value)}
                  onBlur={() => {
                    const next = descriptionDraft.trim();
                    const previous = current?.description ?? "";
                    if (next !== previous) {
                      updateMutation.mutate({ description: next });
                    }
                  }}
                  className="min-h-[4.5rem] w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-xs leading-5 outline-none transition-colors placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                />
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">
                    {" "}{translate("出现在画布")}{" "}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {boardRefs.data?.length ?? 0}
                  </span>
                </div>
                {(boardRefs.data ?? []).length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    {translate("还没有被放进任何画布")}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {(boardRefs.data ?? []).map((ref) => (
                      <li key={ref.node_id}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1.5 text-left text-[11px] transition-colors hover:border-primary/50"
                          onClick={() =>
                            navigate(
                              `${paths.board(ref.board_id)}?node=${encodeURIComponent(ref.node_id)}`,
                            )
                          }
                        >
                          <LayoutGrid className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{ref.board_name}</span>
                          <span className="text-[10px] text-muted-foreground">
                            {translate("定位节点")}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/75">
                  {" "}{translate("状态与来源")}{" "}</h3>
                <label className="flex items-center gap-2 text-xs">
                  <span className="w-[68px] shrink-0 text-muted-foreground/80">{translate("使用状态")}</span>
                  <select
                    aria-label={translate("使用状态")}
                    value={current?.usage_status ?? 0}
                    disabled={!current || updateMutation.isPending}
                    onChange={(event) => updateMutation.mutate({ usage_status: Number(event.target.value) })}
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                  >
                    {STATUS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex items-center gap-2 text-xs">
                  <span className="w-[68px] shrink-0 text-muted-foreground/80">{translate("平台来源")}</span>
                  <input
                    value={sourceDraft}
                    aria-label={translate("平台来源")}
                    placeholder={translate("例如 小红书 / 抖音")}
                    onChange={(event) => setSourceDraft(event.target.value)}
                    onBlur={() => {
                      const next = sourceDraft.trim();
                      if (next !== (current?.platform_source ?? "")) {
                        updateMutation.mutate({ platform_source: next });
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.currentTarget.blur();
                      }
                    }}
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                  />
                </div>
                {kind === "file" ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="w-[68px] shrink-0 text-muted-foreground/80">{translate("来源链接")}</span>
                  <input
                    value={sourceUrlDraft}
                    aria-label={translate("来源链接")}
                    data-testid="asset-source-url"
                    placeholder="https://www.bilibili.com/video/…"
                    onChange={(event) => setSourceUrlDraft(event.target.value)}
                    onBlur={() => {
                      const next = sourceUrlDraft.trim();
                      if (next === (current?.source_url ?? "")) {
                        return;
                      }
                      if (next !== "" && !isHttpUrl(next)) {
                        setError(translate("来源链接必须以 http:// 或 https:// 开头"));
                        return;
                      }
                      setError(null);
                      updateMutation.mutate({ source_url: next });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.currentTarget.blur();
                      }
                    }}
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                  />
                  {current?.source_url && (
                    <a
                      href={current.source_url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={translate("打开来源链接")}
                      data-testid="asset-source-open"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-input bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <ExternalLink className="size-3.5" aria-hidden />
                    </a>
                  )}
                </div>
                ) : null}
              </section>

              <section className="flex flex-wrap gap-2 border-t border-border/70 pt-3">
                {isDesktop() && current && kind === "file" && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void revealPath(current.file_path)}
                  >
                    <FolderOpen className="size-3.5" aria-hidden />
                    {" "}{translate("定位文件")}{" "}</Button>
                )}
                {current && kind === "file" && onFindSimilar && (
                  <Button
                    variant="outline"
                    size="sm"
                    title={translate("用当前素材的向量找相似图")}
                    onClick={() => onFindSimilar(current.id)}
                  >
                    {" "}{translate("找相似")}{" "}</Button>
                )}
                {current && (
                  <a
                    href={assetsApi.thumbnailUrl(baseUrl ?? "", current.id, "large")}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <ExternalLink className="size-3.5" aria-hidden />
                    {" "}{translate("新窗口打开")}{" "}</a>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto text-destructive hover:text-destructive"
                  disabled={!current}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  {" "}{translate("从库中移除")}{" "}</Button>
              </section>
              </div>
            </div>
          </>
        )}
      </aside>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {translate("从库中移除「{{p0}}」？", { p0: current?.file_name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("只移除索引，磁盘上的文件不会被删除；下次扫描会重新入库。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate()}
            >
              {" "}{translate("移除")}{" "}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
