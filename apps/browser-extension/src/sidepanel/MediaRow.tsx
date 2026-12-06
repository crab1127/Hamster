import { useState } from "react";
import { ExternalLink, Film, Image as ImageIcon, Music4, Play } from "lucide-react";
import { describeItem, kindLabel } from "@/shared/media";
import type { MediaItem } from "@/shared/media";
import type { ImportState } from "@/shared/importer";

const KIND_ICON = {
  image: ImageIcon,
  video: Film,
  audio: Music4,
} as const;

function Thumb({ item }: { item: MediaItem }) {
  const [broken, setBroken] = useState(false);
  const source = item.thumbnailUrl ?? (item.kind === "image" ? item.url : item.posterUrl);
  const Icon = KIND_ICON[item.kind];

  return (
    <div className="relative size-12 shrink-0 overflow-hidden rounded border bg-muted">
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
        />
      ) : (
        <div className="grid size-full place-items-center text-muted-foreground">
          <Icon className="size-4" />
        </div>
      )}
      {item.kind === "video" && source && !broken && (
        <span className="absolute inset-0 grid place-items-center bg-black/30">
          <Play className="size-4 fill-white text-white" />
        </span>
      )}
    </div>
  );
}

/** 入库状态徽标：`idle` 不显示，其余给一句确定的结果与配色。 */
function ImportBadge({ state }: { state: ImportState | undefined }) {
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
  const text: Record<Exclude<ImportState["phase"], "idle">, string> = {
    queued: "排队中",
    running: "导入中…",
    done: "已入库",
    deduped: "已存在",
    error: "失败",
  };
  return (
    <span
      className={`ml-1 shrink-0 rounded-sm px-1 text-[10px] ${tone[state.phase]}`}
      aria-label={`入库状态：${text[state.phase]}`}
      title={state.error ?? text[state.phase]}
    >
      {text[state.phase]}
    </span>
  );
}

interface MediaRowProps {
  item: MediaItem;
  selected: boolean;
  onToggle: (id: string) => void;
  state: ImportState | undefined;
}

export function MediaRow({ item, selected, onToggle, state }: MediaRowProps) {
  return (
    <li
      className={`group flex items-center gap-2.5 rounded-md p-1.5 hover:bg-muted/60 ${
        selected ? "bg-primary/5" : ""
      }`}
    >
      <input
        type="checkbox"
        checked={selected}
        onChange={() => onToggle(item.id)}
        aria-label={`选择 ${item.label}`}
        className="size-3.5 shrink-0 accent-primary"
      />
      <Thumb item={item} />

      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium" title={item.label}>
          {item.label}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={item.url}>
          {kindLabel(item.kind)} · {describeItem(item)}
          {item.source !== "dom" && (
            <span className="ml-1 rounded-sm bg-muted px-1 text-[10px]">
              {item.source === "network" ? "网络" : "性能"}
            </span>
          )}
          <ImportBadge state={state} />
        </p>
        {state?.phase === "error" && state.error && (
          <p className="mt-0.5 truncate text-[10px] text-destructive" title={state.error}>
            {state.error}
          </p>
        )}
      </div>

      <a
        href={item.url}
        target="_blank"
        rel="noreferrer"
        title="在新标签页打开原文件"
        className="rounded p-1 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      >
        <ExternalLink className="size-3.5" />
      </a>
    </li>
  );
}
