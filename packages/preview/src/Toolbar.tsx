import {
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minus,
  Plus,
  RotateCw,
  X,
} from "lucide-react";

interface ToolbarProps {
  index: number;
  total: number;
  hasPrev: boolean;
  hasNext: boolean;
  canZoom: boolean;
  canRotate: boolean;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onFit: () => void;
  onActual: () => void;
  onRotate: () => void;
  onFullscreen: () => void;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;

function iconButtonClass(disabled = false) {
  return (
    "flex size-7 items-center justify-center rounded-full transition-colors " +
    (disabled
      ? "text-white/20"
      : "text-white/70 hover:bg-white/15 hover:text-white")
  );
}

/** 底部悬浮条：翻页 / 缩放 / 适应 / 1:1 / 旋转 / 全屏 / 关闭。 */
export function Toolbar({
  index,
  total,
  hasPrev,
  hasNext,
  canZoom,
  canRotate,
  zoom,
  onZoomChange,
  onFit,
  onActual,
  onRotate,
  onFullscreen,
  onClose,
  onPrev,
  onNext,
}: ToolbarProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
      <div className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-white/10 bg-neutral-900/85 px-1.5 py-1 shadow-xl backdrop-blur-md">
        <button
          type="button"
          aria-label="上一张"
          title="上一张（←）"
          disabled={!hasPrev}
          onClick={onPrev}
          className={iconButtonClass(!hasPrev)}
        >
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="下一张"
          title="下一张（→）"
          disabled={!hasNext}
          onClick={onNext}
          className={iconButtonClass(!hasNext)}
        >
          <ChevronRight className="size-4" aria-hidden />
        </button>

        <span className="mx-1 h-6 w-px bg-white/10" aria-hidden />
        <span className="px-1 text-[10px] tabular-nums text-white/40">
          {index + 1} / {total}
        </span>

        {canZoom && (
          <>
            <span className="mx-1 h-6 w-px bg-white/10" aria-hidden />
            <button
              type="button"
              aria-label="缩小"
              title="缩小（-）"
              onClick={() => onZoomChange(Math.max(MIN_ZOOM, zoom / 1.25))}
              className={iconButtonClass()}
            >
              <Minus className="size-4" aria-hidden />
            </button>
            <input
              type="range"
              aria-label="缩放比例"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.05}
              value={zoom}
              onChange={(event) => onZoomChange(Number(event.target.value))}
              className="h-1 w-28 cursor-pointer accent-white"
            />
            <button
              type="button"
              aria-label="放大"
              title="放大（+）"
              onClick={() => onZoomChange(Math.min(MAX_ZOOM, zoom * 1.25))}
              className={iconButtonClass()}
            >
              <Plus className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              title="适应窗口（0）"
              onClick={onFit}
              className="min-w-12 rounded-full px-2 py-1 text-[11px] tabular-nums text-white/70 transition-colors hover:bg-white/15 hover:text-white"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              title="实际像素（1）"
              onClick={onActual}
              className="rounded-full px-2 py-1 text-[11px] text-white/70 transition-colors hover:bg-white/15 hover:text-white"
            >
              1:1
            </button>
          </>
        )}

        {canRotate && (
          <button
            type="button"
            aria-label="旋转 90°"
            title="旋转 90°（R）"
            onClick={onRotate}
            className={iconButtonClass()}
          >
            <RotateCw className="size-4" aria-hidden />
          </button>
        )}

        <button
          type="button"
          aria-label="全屏"
          title="全屏（F）"
          onClick={onFullscreen}
          className={iconButtonClass()}
        >
          <Maximize className="size-4" aria-hidden />
        </button>

        <span className="mx-1 h-6 w-px bg-white/10" aria-hidden />
        <button
          type="button"
          aria-label="关闭预览"
          title="关闭（Esc）"
          onClick={onClose}
          className={iconButtonClass()}
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
