import { useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "@hdm/i18n/react";
import { Check, ExternalLink, Film, Image as ImageIcon, Music4, TriangleAlert } from "lucide-react";
import { extOf, formatBytes, formatDuration, hostOf } from "@/shared/media";
import type { MediaItem } from "@/shared/media";
import type { ImportState } from "@/shared/importer";

/**
 * 素材卡片（迭代 23）。
 *
 * 从「一行一条」改成「一格一条」，理由是筛选：分辨率 / 大小 / 方向这些维度，
 * 用户需要**看见**才能判断该筛什么——列表里一行只有两个小字，图片长什么样全靠想象。
 * 参考实现（`anycdm` 的 side-panel）也是网格，这里沿用它的信息密度：
 * 缩略图占主体，尺寸 / 体积 / 格式压在图上的角标里。
 *
 * 缩略图还兼一个职责：**回填尺寸**。DOM 嗅探拿不到 `naturalWidth` 的懒加载图、
 * 以及完全没有尺寸的音视频，靠这里的 `onLoad` / `onLoadedMetadata` 补上，
 * 分辨率筛选才有数据可用（这是筛选的地基，不是锦上添花）。
 */

const KIND_ICON = {
  image: ImageIcon,
  video: Film,
  audio: Music4,
} as const;

/** 尺寸回填回调：只在「原本不知道」时触发，避免每张卡都往上冒泡。 */
export type Measured = (id: string, width: number, height: number) => void;

interface ThumbProps {
  item: MediaItem;
  measured: Measured;
}

function Thumb({ item, measured }: ThumbProps) {
  const { t } = useTranslation("panel");
  const [broken, setBroken] = useState(false);
  // 图片用原图（能显示才说明地址有效），音视频用封面。
  const source = item.thumbnailUrl ?? (item.kind === "image" ? item.url : item.posterUrl);
  const Icon = KIND_ICON[item.kind];
  const unknownSize = item.width === null || item.height === null;

  const backfill = (width: number, height: number) => {
    if (width > 0 && height > 0) {
      measured(item.id, width, height);
    }
  };

  return (
    <div className="relative aspect-4/3 w-full overflow-hidden rounded-t-md bg-muted">
      {source && !broken ? (
        <img
          src={source}
          alt=""
          loading="lazy"
          decoding="async"
          // 防盗链站对 `chrome-extension://` 来源多半直接 403，不带 referer 反而更容易出图。
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setBroken(true)}
          onLoad={(event) => {
            if (unknownSize) {
              backfill(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight);
            }
          }}
        />
      ) : item.kind === "video" && unknownSize ? (
        /*
         * 没有封面、也不知道尺寸的视频：拉一次元数据（`preload=metadata` 只取头部，
         * 不会下整片）。`<video>` 是唯一能拿到**视频本身**分辨率的东西——
         * 拿封面尺寸代替会把 672×378 的封面当成 1080p 视频的尺寸。
         */
        <video
          src={item.url}
          preload="metadata"
          muted
          playsInline
          className="size-full object-cover"
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            backfill(video.videoWidth, video.videoHeight);
          }}
          onError={() => setBroken(true)}
        />
      ) : (
        <div className="grid size-full place-items-center text-muted-foreground">
          <Icon className="size-5" />
        </div>
      )}

      {/* 角标：格式 / 尺寸 / 体积。拿不到的就不显示，不编 0。 */}
      <div className="pointer-events-none absolute inset-x-1 bottom-1 flex flex-wrap items-end gap-1">
        {extOf(item) !== "" && <Chip>{extOf(item).toUpperCase()}</Chip>}
        {item.width !== null && item.height !== null && (
          <Chip>
            {item.width}×{item.height}
          </Chip>
        )}
        {formatBytes(item.size) !== null && <Chip>{formatBytes(item.size)}</Chip>}
        {item.duration !== null && <Chip>{formatDuration(item.duration)}</Chip>}
      </div>

      {item.kind !== "image" && (
        <span className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="grid size-7 place-items-center rounded-full bg-black/45">
            <Icon className="size-3.5 text-white" />
          </span>
        </span>
      )}

      {!item.importable && (
        <span
          className="absolute inset-x-0 top-0 flex items-center gap-1 bg-amber-500/90 px-1 py-0.5 text-[10px] text-black"
          title={t("card.notImportableTitle")}
        >
          <TriangleAlert className="size-3" />
          {t("card.notImportable")}
        </span>
      )}
    </div>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-sm bg-black/60 px-1 text-[10px] leading-4 text-white tabular-nums">
      {children}
    </span>
  );
}

/** 入库状态徽标：`idle` 不显示，其余给一句确定的结果与配色。 */
function ImportBadge({ state }: { state: ImportState | undefined }) {
  const { t } = useTranslation("panel");
  if (!state || state.phase === "idle") {
    return null;
  }
  const tone: Record<Exclude<ImportState["phase"], "idle">, string> = {
    queued: "bg-muted text-muted-foreground",
    running: "bg-sky-500/15 text-sky-700",
    done: "bg-emerald-500/15 text-emerald-700",
    deduped: "bg-amber-500/15 text-amber-700",
    error: "bg-destructive/15 text-destructive",
  };
  const label = t(`card.status.${state.phase}`);
  return (
    <span
      className={`rounded-sm px-1 text-[10px] ${tone[state.phase]}`}
      aria-label={t("card.importStatusAria", { status: label })}
      title={state.error ?? label}
    >
      {label}
    </span>
  );
}

interface MediaCardProps {
  item: MediaItem;
  selected: boolean;
  onToggle: (id: string) => void;
  state: ImportState | undefined;
  measured: Measured;
}

export function MediaCard({ item, selected, onToggle, state, measured }: MediaCardProps) {
  const { t } = useTranslation("panel");
  const selectable = item.importable;
  const failed = state?.phase === "error";

  return (
    <li
      className={`group relative flex flex-col overflow-hidden rounded-md border transition-colors ${
        selected ? "border-primary ring-1 ring-primary/40" : "border-border hover:border-primary/40"
      }`}
    >
      {/* 整卡是一个按钮：键盘能 Tab 到、能空格勾选，比给 `li` 绑 onClick 更正规。 */}
      <button
        type="button"
        disabled={!selectable}
        onClick={() => onToggle(item.id)}
        aria-pressed={selected}
        aria-label={`${selectable ? t("card.select") : t("card.cannotImport")}${item.label}`}
        className={`flex flex-col text-left ${
          selectable ? "cursor-pointer" : "cursor-not-allowed opacity-70"
        }`}
      >
        <Thumb item={item} measured={measured} />

        {/* 勾选圈：整卡可点，这里只是视觉反馈。 */}
        <span
          aria-hidden="true"
          className={`absolute left-1 top-1 grid size-4 place-items-center rounded-sm border ${
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-white/70 bg-black/30 text-transparent"
          }`}
        >
          <Check className="size-3" />
        </span>

        <div className="flex w-full min-w-0 flex-col gap-0.5 p-1.5">
          <p className="truncate text-[11px] font-medium leading-tight" title={item.label}>
            {item.label}
          </p>
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate text-[10px] text-muted-foreground" title={item.url}>
              {hostOf(item.url)}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {item.source !== "dom" && (
                <span className="rounded-sm bg-muted px-1 text-[10px] text-muted-foreground">
                  {item.source === "network"
                    ? t("card.sourceNetwork")
                    : t("card.sourcePerformance")}
                </span>
              )}
              <ImportBadge state={state} />
            </span>
          </div>
          {failed && state.error && (
            <p className="line-clamp-2 text-[10px] leading-snug text-destructive" title={state.error}>
              {state.error}
            </p>
          )}
        </div>
      </button>

      <a
        href={item.url}
        target="_blank"
        rel="noreferrer"
        title={t("card.openOriginal")}
        className="absolute right-1 top-1 rounded bg-black/40 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      >
        <ExternalLink className="size-3" />
      </a>
    </li>
  );
}
