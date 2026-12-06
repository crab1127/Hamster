import { useState, type DragEvent, type MouseEvent } from "react";
import { AudioLines, Check, File, Film, Image as ImageIcon, ImageOff } from "lucide-react";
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
  const showImage = Boolean(baseUrl) && asset.has_thumbnail && !broken;
  const duration = formatDuration(asset.duration_ms);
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
        {showImage ? (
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
          {(asset.extension ?? "未知").toUpperCase()} · {formatBytes(asset.file_size)}
        </span>
      </div>
    </button>
  );
}
