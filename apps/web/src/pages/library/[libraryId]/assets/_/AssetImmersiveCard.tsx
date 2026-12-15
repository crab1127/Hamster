import { translate } from "@/i18n";
import {
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from "react";
import { Check, Globe2, ImageOff } from "lucide-react";
import { assetsApi } from "@/api/assets";
import type { AssetDTO } from "@/api/types";
import { FileIcon } from "@/components/FileIcon";
import { HDM_ASSET_IDS_MIME } from "@assets/_/virtualFolderTree";
import { formatBytes, formatDuration, formatScore } from "@/lib/format";

interface AssetImmersiveCardProps {
  asset: AssetDTO;
  baseUrl?: string;
  selected: boolean;
  active?: boolean;
  dragIds?: string[];
  onSelect: (id: string, event: MouseEvent) => void;
  onOpen?: (id: string) => void;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function sourceBadge(asset: AssetDTO): string | null {
  if (asset.capture_kind === "page") return translate("整页截图");
  if (asset.capture_kind === "region") return translate("区域截图");
  const kind = asset.kind ?? "file";
  if (kind === "link") return asset.has_content ? translate("剪藏") : translate("链接");
  if (kind === "text") return translate("摘录");
  return null;
}

/** 图片区高度由布局矩形决定，卡片铺满外层容器；信息用底部渐变浮层呈现。 */
export function AssetImmersiveCard({
  asset,
  baseUrl,
  selected,
  active,
  dragIds,
  onSelect,
  onOpen,
}: AssetImmersiveCardProps) {
  const [broken, setBroken] = useState(false);
  // 图片解码完成前保持中性骨架，不在加载中途回退到文件图标——避免「闪一下图标再出缩略图」。
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  // 命中 HTTP 缓存时 onLoad 可能在挂载前就已派发完，只靠 onLoad 会永远停在灰块。
  // 挂载后同步查一次 complete，缓存命中直接亮图，不再走 150ms 淡入。
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) setLoaded(true);
  }, []);
  const kind = asset.kind ?? "file";
  const host = kind === "link" ? hostOf(asset.file_path) : "";
  const showImage = kind === "file" && Boolean(baseUrl) && asset.has_thumbnail && !broken;
  const duration = formatDuration(asset.duration_ms);
  const badge = sourceBadge(asset);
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
      data-active={active ? "true" : undefined}
      aria-label={`${asset.file_name}${selected ? translate("（已选中）") : ""}`}
      onClick={(event) => onSelect(asset.id, event)}
      onDoubleClick={() => onOpen?.(asset.id)}
      onDragStart={onDragStart}
      className={
        "group relative block h-full w-full overflow-hidden rounded-xl border bg-card text-left shadow-card transition-[box-shadow,transform,border-color] duration-200 " +
        "hover:-translate-y-0.5 hover:shadow-card-hover " +
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 " +
        (selected
          ? "border-primary/70 ring-1 ring-primary/50"
          : active
            ? "border-primary/45 ring-1 ring-primary/25"
            : "border-border hover:border-primary/35")
      }
    >
      {kind === "link" ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-muted/40 to-muted px-3 text-muted-foreground">
          <Globe2 className="size-7 opacity-70" aria-hidden />
          <span className="line-clamp-2 break-all text-center text-[11px] leading-4">{host}</span>
        </div>
      ) : kind === "text" ? (
        <div className="h-full w-full overflow-hidden bg-gradient-to-br from-muted/30 to-muted/70 p-3">
          <p className="line-clamp-6 whitespace-pre-wrap break-all text-[11px] leading-[1.55] text-muted-foreground">
            {asset.description}
          </p>
        </div>
      ) : showImage ? (
        <>
          {/* 中性骨架铺底：图片未解码前只显示它，不再露出文件图标。 */}
          <div
            aria-hidden
            className={`absolute inset-0 bg-muted/60 ${loaded ? "opacity-0" : "opacity-100"}`}
          />
          <img
            ref={imgRef}
            src={assetsApi.thumbnailUrl(baseUrl as string, asset.id, "medium")}
            alt={asset.file_name}
            loading="eager"
            decoding="async"
            className={`h-full w-full object-cover transition-[opacity,transform] duration-150 ease-out group-hover:scale-[1.04] ${
              loaded ? "opacity-100" : "opacity-0"
            }`}
            onLoad={() => setLoaded(true)}
            onError={() => setBroken(true)}
          />
        </>
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-muted/40 text-muted-foreground/70">
          {asset.has_thumbnail && broken ? (
            <ImageOff className="size-8 opacity-70" aria-hidden />
          ) : (
            <FileIcon asset={asset} className="size-12" />
          )}
        </div>
      )}

      {/* 底部信息浮层：hover / 选中 / 聚焦时显现，避免常态遮挡画面。 */}
      <div
        className={
          "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2.5 pb-2 pt-8 transition-opacity duration-200 " +
          (selected || active
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100")
        }
      >
        <span className="block truncate text-[11px] font-medium leading-4 text-white">
          {asset.file_name}
        </span>
        <span className="block truncate text-[10px] leading-3 text-white/70">
          {kind === "file"
            ? `${(asset.extension ?? translate("未知")).toUpperCase()} · ${formatBytes(asset.file_size)}`
            : kind === "link"
              ? `${asset.has_content ? translate("剪藏") : translate("链接")} · ${host}`
              : translate("摘录 · {{p0}} 字", { p0: (asset.description ?? "").replace(/\s/g, "").length })}
        </span>
      </div>

      {badge && (
        <span className="absolute bottom-1.5 left-1.5 rounded-md bg-background/85 px-1.5 py-0.5 text-[10px] font-medium leading-none text-foreground shadow-sm backdrop-blur-sm">
          {badge}
        </span>
      )}

      {duration && (
        <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white backdrop-blur-sm">
          {duration}
        </span>
      )}

      {score && (
        <span
          title={translate("相似度 {{p0}}（越大越相似）", { p0: score })}
          className="absolute left-1.5 top-1.5 rounded-md bg-background/85 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums text-foreground shadow-sm backdrop-blur-sm"
        >
          {score}
        </span>
      )}

      {selected && (
        <>
          <span className="pointer-events-none absolute inset-0 bg-primary/5" />
          <span className="absolute right-1.5 top-1.5 flex size-[18px] items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
        </>
      )}
    </button>
  );
}
