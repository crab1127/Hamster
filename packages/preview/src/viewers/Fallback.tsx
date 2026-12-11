import { FileQuestion, Globe2, ExternalLink } from "lucide-react";
import type { PreviewAsset } from "../types";

function formatSize(size?: number): string {
  if (!size || size <= 0) {
    return "—";
  }
  const units = ["B", "KB", "MB", "GB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** 没有渲染器时的兜底：说清楚为什么看不了，并给一条能走的路。 */
export function UnsupportedViewer({
  asset,
  reason,
  onOpenExternal,
}: {
  asset: PreviewAsset;
  reason?: string;
  onOpenExternal?: (asset: PreviewAsset) => void;
}) {
  return (
    <div className="flex h-full w-full items-center justify-center px-8">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <FileQuestion className="size-10 text-white/40" aria-hidden />
        <p className="max-w-full truncate text-sm text-white/80" title={asset.fileName}>
          {asset.fileName}
        </p>
        <p className="text-[11px] text-white/45">
          {(asset.extension ?? "未知格式").toUpperCase()} · {formatSize(asset.size)}
        </p>
        <p className="text-xs text-white/60">{reason ?? "这个格式还没有预览器"}</p>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {onOpenExternal && (
            <button
              type="button"
              onClick={() => onOpenExternal(asset)}
              className="rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs text-white/85 transition-colors hover:bg-white/15"
            >
              用系统程序打开
            </button>
          )}
          <a
            href={asset.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-white/60 transition-colors hover:text-white/85"
          >
            <ExternalLink className="size-3.5" aria-hidden />
            在浏览器打开
          </a>
        </div>
      </div>
    </div>
  );
}

/** 网页链接素材：预览区没有可渲染的画面，给域名 + 跳转。 */
export function LinkViewer({ asset }: { asset: PreviewAsset }) {
  const href = asset.externalUrl ?? "";
  return (
    <div className="flex h-full w-full items-center justify-center px-8">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <Globe2 className="size-10 text-white/40" aria-hidden />
        <p className="max-w-full break-all text-xs text-white/70">{href || asset.fileName}</p>
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs text-white/85 transition-colors hover:bg-white/15"
          >
            <ExternalLink className="size-3.5" aria-hidden />
            打开原页
          </a>
        )}
      </div>
    </div>
  );
}
