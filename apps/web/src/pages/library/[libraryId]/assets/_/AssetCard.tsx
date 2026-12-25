import { translate } from "@/i18n";
import { useState, type DragEvent, type MouseEvent } from "react";
import { Check, Globe2, ImageOff } from "lucide-react";
import { assetsApi } from "@/api/assets";
import type { AssetDTO } from "@/api/types";
import { FileIcon } from "@/components/FileIcon";
import { HDM_ASSET_IDS_MIME } from "@assets/_/virtualFolderTree";
import {
  formatBytes,
  formatDuration,
  formatImportStamp,
  formatScore,
} from "@/lib/format";

/** 文件名 + 导入时间两行文案的固定高度，虚拟滚动按固定行高估算。 */
export const ICON_LABEL_HEIGHT = 46;
/** Windows 图标视图的紧凑间距。 */
export const ICON_GAP = 10;

/** 由图标滑块统一派生缩略图高、卡片总高、网格间距与最小列宽。 */
export function getCardMetrics(iconSize: number) {
  const thumbHeight = Math.max(64, Math.min(240, iconSize));
  return {
    thumbHeight,
    cardHeight: thumbHeight + ICON_LABEL_HEIGHT,
    gap: ICON_GAP,
    minCellWidth: Math.max(104, thumbHeight + 44),
  };
}

interface AssetCardProps {
  asset: AssetDTO;
  /** 服务端基址；未就绪时不渲染 `<img>`，避免拼出无效 URL。 */
  baseUrl?: string;
  /** 缩略图槽高度（px），由图标大小滑块驱动。 */
  thumbHeight: number;
  selected: boolean;
  /** 右侧详情栏正在预览这张（与“选中”区分：单选预览不进入批量选择）。 */
  active?: boolean;
  /** 拖到虚拟夹时带上的 id 列表（通常为当前多选，否则仅自身）。 */
  dragIds?: string[];
  onSelect: (id: string, event: MouseEvent) => void;
  /** 双击 → 主区进入预览。 */
  onOpen?: (id: string) => void;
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
    return translate("整页截图");
  }
  if (asset.capture_kind === "region") {
    return translate("区域截图");
  }
  const kind = asset.kind ?? "file";
  if (kind === "link") {
    return asset.has_content ? translate("剪藏") : translate("链接");
  }
  if (kind === "text") {
    return translate("摘录");
  }
  return null;
}

/**
 * Windows 资源管理器「图标」视图风格的素材格：
 * 上方居中完整显示缩略图（object-contain 不裁切），下方居中两行文件名与导入时间，
 * 无边框/阴影；选中态用浅蓝底与细蓝描边。
 */
export function AssetCard({
  asset,
  baseUrl,
  thumbHeight,
  selected,
  active,
  dragIds,
  onSelect,
  onOpen,
}: AssetCardProps) {
  // 缩略图 404（还没生成）与加载失败都退化成占位；SSE 刷新后组件重挂会重新尝试。
  const [broken, setBroken] = useState(false);
  const kind = asset.kind ?? "file";
  const host = kind === "link" ? hostOf(asset.file_path) : "";
  const showImage = kind === "file" && Boolean(baseUrl) && asset.has_thumbnail && !broken;
  const duration = formatDuration(asset.duration_ms);
  const badge = sourceBadge(asset);
  // 只有语义检索结果带分数；关键词搜索 / 普通列表不显示徽标。
  const score = formatScore(asset.score);
  const meta =
    formatImportStamp(asset.created_at) ||
    (kind === "file"
      ? `${(asset.extension ?? translate("未知")).toUpperCase()} · ${formatBytes(asset.file_size)}`
      : kind === "link"
        ? `${asset.has_content ? translate("剪藏") : translate("链接")} · ${host}`
        : translate("摘录 · {{p0}} 字", { p0: (asset.description ?? "").replace(/\s/g, "").length }));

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
      title={asset.file_name}
      onClick={(event) => onSelect(asset.id, event)}
      onDoubleClick={() => onOpen?.(asset.id)}
      onDragStart={onDragStart}
      className={
        "group relative flex h-full w-full flex-col items-center overflow-hidden rounded-md text-left transition-colors " +
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 " +
        (selected
          ? "bg-primary/10 outline outline-1 -outline-offset-1 outline-primary/70"
          : active
            ? "bg-muted/60 outline outline-1 -outline-offset-1 outline-primary/35"
            : "hover:bg-muted/40")
      }
    >
      <div
        className="relative flex w-full shrink-0 items-center justify-center overflow-hidden"
        style={{ height: thumbHeight }}
      >
        {kind === "link" ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-muted/20 px-2 text-muted-foreground">
            <Globe2 className="size-7 opacity-70" aria-hidden />
            <span className="line-clamp-2 break-all text-center text-[10px] leading-3">{host}</span>
          </div>
        ) : kind === "text" ? (
          <div className="h-full w-full overflow-hidden bg-muted/20 p-2">
            <p className="line-clamp-5 whitespace-pre-wrap break-all text-[10px] leading-[1.45] text-muted-foreground">
              {asset.description}
            </p>
          </div>
        ) : showImage ? (
          <img
            src={assetsApi.thumbnailUrl(baseUrl as string, asset.id, "medium")}
            alt={asset.file_name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain"
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-muted-foreground/70">
            {asset.has_thumbnail && broken ? (
              <ImageOff className="size-7 opacity-70" aria-hidden />
            ) : (
              <FileIcon asset={asset} className="size-11" />
            )}
          </div>
        )}

        {badge && (
          <span className="absolute bottom-1 left-1 rounded bg-background/85 px-1 py-0.5 text-[9px] font-medium leading-none text-foreground shadow-sm backdrop-blur-sm">
            {badge}
          </span>
        )}

        {duration && (
          <span className="absolute bottom-1 right-1 rounded bg-black/65 px-1 py-0.5 font-mono text-[9px] leading-none text-white backdrop-blur-sm">
            {duration}
          </span>
        )}

        {score && (
          <span
            title={translate("相似度 {{p0}}（越大越相似）", { p0: score })}
            className="absolute left-1 top-1 rounded bg-background/85 px-1 py-0.5 font-mono text-[9px] font-medium leading-none tabular-nums text-foreground shadow-sm backdrop-blur-sm"
          >
            {score}
          </span>
        )}

        {selected && (
          <span className="absolute right-1 top-1 flex size-[18px] items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
        )}
      </div>

      <div
        className="flex w-full shrink-0 flex-col items-center justify-center gap-0.5 px-1 text-center"
        style={{ height: ICON_LABEL_HEIGHT }}
      >
        <span className="line-clamp-2 w-full break-all text-[11px] font-medium leading-[14px] text-foreground/90">
          {asset.file_name}
        </span>
        <span className="w-full truncate text-[10px] leading-[13px] text-muted-foreground/90">
          {meta}
        </span>
      </div>
    </button>
  );
}
