import { useState, type DragEvent, type MouseEvent } from "react";
import {
  AudioLines,
  Check,
  File,
  Film,
  Globe2,
  Image as ImageIcon,
  ImageOff,
} from "lucide-react";
import { assetsApi } from "@/api/assets";
import type { AssetDTO } from "@/api/types";
import { HDM_ASSET_IDS_MIME } from "@/features/library/virtualFolderTree";
import { formatBytes, formatDuration, formatScore } from "@/lib/format";

/** 卡片总高固定，虚拟滚动才能按固定行高估算。 */
export const CARD_HEIGHT = 190;
export const CARD_GAP = 12;

interface AssetCardProps {
  asset: AssetDTO;
  /** 服务端基址；未就绪时不渲染 `<img>`，避免拼出无效 URL。 */
  baseUrl?: string;
  selected: boolean;
  /** 拖到虚拟夹时带上的 id 列表（通常为当前多选，否则仅自身）。 */
  dragIds?: string[];
  onSelect: (id: string, event: MouseEvent) => void;
}

/** 链接素材的域名：卡片上比整条 URL 更好认。 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * 卡片左下角的那一枚来源角标（迭代 25）。
 *
 * 只回答一个问题：「这条素材是怎么来的」。文件素材只有截图才需要标注，
 * 链接 / 摘录全都要——剪藏和纯链接在列表里长得一模一样，不给标记用户分不清。
 */
function sourceBadge(asset: AssetDTO): string | null {
  if (asset.capture_kind === "page") {
    return "整页截图";
  }
  if (asset.capture_kind === "region") {
    return "区域截图";
  }
  const kind = asset.kind ?? "file";
  if (kind === "link") {
    return asset.has_content ? "剪藏" : "链接";
  }
  if (kind === "text") {
    return "摘录";
  }
  return null;
}

/** 直接返回 JSX，不在渲染期“造组件”（React Compiler 不允许）。 */
function renderFallbackIcon(asset: AssetDTO) {
  const className = "size-7";
  const extension = asset.extension?.toLowerCase() ?? "";
  if (asset.mime_type?.startsWith("video/")) {
    return <Film className={className} aria-hidden />;
  }
  if (asset.mime_type?.startsWith("audio/")) {
    return <AudioLines className={className} aria-hidden />;
  }
  if (
    asset.mime_type?.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "gif"].includes(extension)
  ) {
    return <ImageIcon className={className} aria-hidden />;
  }
  return <File className={className} aria-hidden />;
}

export function AssetCard({ asset, baseUrl, selected, dragIds, onSelect }: AssetCardProps) {
  // 缩略图 404（还没生成）与加载失败都退化成占位；SSE 刷新后组件重挂会重新尝试。
  const [broken, setBroken] = useState(false);
  const kind = asset.kind ?? "file";
  const host = kind === "link" ? hostOf(asset.file_path) : "";
  const showImage = kind === "file" && Boolean(baseUrl) && asset.has_thumbnail && !broken;
  const duration = formatDuration(asset.duration_ms);
  const badge = sourceBadge(asset);
  // 只有语义检索结果带分数；关键词搜索 / 普通列表不显示徽标。
  const score = formatScore(asset.score);

  const onDragStart = (event: DragEvent) => {
    const ids = dragIds && dragIds.length > 0 ? dragIds : [asset.id];
    event.dataTransfer.setData(HDM_ASSET_IDS_MIME, JSON.stringify(ids));
    event.dataTransfer.effectAllowed = "copy";
  };

  return (
    <button
      type="button"
      draggable
      aria-pressed={selected}
      aria-label={`${asset.file_name}${selected ? "（已选中）" : ""}`}
      onClick={(event) => onSelect(asset.id, event)}
      onDragStart={onDragStart}
      className={
        "group flex h-full flex-col overflow-hidden rounded-md border bg-card text-left transition-colors " +
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring " +
        (selected ? "border-primary" : "border-border hover:border-primary/60")
      }
    >
      <div className="relative h-[132px] w-full shrink-0 overflow-hidden bg-muted">
        {kind === "link" ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-3 text-muted-foreground">
            <Globe2 className="size-7" aria-hidden />
            <span className="line-clamp-2 break-all text-center text-[11px] leading-4">{host}</span>
          </div>
        ) : kind === "text" ? (
          <div className="h-full w-full overflow-hidden p-2.5">
            <p className="line-clamp-5 whitespace-pre-wrap break-all text-[11px] leading-4 text-muted-foreground">
              {asset.description}
            </p>
          </div>
        ) : showImage ? (
          <img
            src={assetsApi.thumbnailUrl(baseUrl as string, asset.id, "medium")}
            alt={asset.file_name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
            {asset.has_thumbnail && broken ? (
              <ImageOff className="size-7" aria-hidden />
            ) : (
              renderFallbackIcon(asset)
            )}
          </div>
        )}

        {badge && (
          <span className="absolute bottom-1 left-1 rounded bg-background/90 px-1 text-[10px] font-medium leading-4 text-foreground shadow-sm">
            {badge}
          </span>
        )}

        {duration && (
          <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] leading-4 text-white">
            {duration}
          </span>
        )}

        {score && (
          <span
            title={`相似度 ${score}（越大越相似）`}
            className="absolute left-1 top-1 rounded bg-background/90 px-1 text-[10px] font-medium leading-4 tabular-nums text-foreground shadow-sm"
          >
            {score}
          </span>
        )}

        {selected && (
          <>
            <span className="pointer-events-none absolute inset-0 ring-2 ring-primary ring-inset" />
            <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-3" aria-hidden />
            </span>
          </>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-0.5 px-2 py-1.5">
        <span className="line-clamp-2 text-xs leading-4 break-all">{asset.file_name}</span>
        <span className="mt-auto truncate text-[11px] text-muted-foreground">
          {kind === "file"
            ? `${(asset.extension ?? "未知").toUpperCase()} · ${formatBytes(asset.file_size)}`
            : kind === "link"
              ? `${asset.has_content ? "剪藏" : "链接"} · ${host}`
              : `摘录 · ${(asset.description ?? "").replace(/\s/g, "").length} 字`}
        </span>
      </div>
    </button>
  );
}
