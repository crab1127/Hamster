import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PreviewBody } from "./PreviewBody";
import { Toolbar } from "./Toolbar";
import { resolvePreview, wantsZoom } from "./resolve";
import type { PreviewAsset } from "./types";

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;

export interface PreviewHostProps {
  assets: PreviewAsset[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** 桌面端「用系统程序打开」；浏览器端不传，兜底只留「在浏览器打开」。 */
  onOpenExternal?: (asset: PreviewAsset) => void;
}

/**
 * 双击素材后的预览画布。
 *
 * 只接管**主区**：左侧栏与右侧 Inspector 原样保留，所以预览不是遮罩弹层，
 * 而是主区的一种模式——Esc / 关闭按钮退回网格。
 */
export function PreviewHost({ assets, index, onIndexChange, onClose, onOpenExternal }: PreviewHostProps) {
  const asset = assets[index];
  const descriptor = useMemo(() => (asset ? resolvePreview(asset) : null), [asset]);
  const kind = descriptor?.kind ?? "unsupported";

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [baseWidth, setBaseWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // 换素材时把视图状态归位（渲染期派生重置，与 AssetPlayer 同一模式）。
  const [loadedId, setLoadedId] = useState(asset?.id ?? "");
  if (asset && loadedId !== asset.id) {
    setLoadedId(asset.id);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setRotation(0);
    setNatural(null);
    setBaseWidth(0);
    setFailed(false);
  }

  const toggleFullscreen = useCallback(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    void element.requestFullscreen?.();
  }, []);

  const fit = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const actualSize = useCallback(() => {
    if (natural && baseWidth > 0) {
      setZoom(Math.min(MAX_ZOOM, natural.width / baseWidth));
      setPan({ x: 0, y: 0 });
      return;
    }
    setZoom(1);
  }, [baseWidth, natural]);

  const canZoom = wantsZoom(kind);
  const canRotate = kind === "image";

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      // 焦点在滑杆/输入框时要放行方向键与 +/-，否则会跟控件抢。
      const editing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;

      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (editing) {
        return;
      }
      if (event.key === "ArrowLeft" && index > 0) {
        onIndexChange(index - 1);
        return;
      }
      if (event.key === "ArrowRight" && index < assets.length - 1) {
        onIndexChange(index + 1);
        return;
      }
      if (event.key === "+" || event.key === "=") {
        setZoom((value) => Math.min(MAX_ZOOM, value * 1.25));
        return;
      }
      if (event.key === "-") {
        setZoom((value) => Math.max(MIN_ZOOM, value / 1.25));
        return;
      }
      if (event.key === "0") {
        fit();
        return;
      }
      if (event.key === "1") {
        actualSize();
        return;
      }
      if (event.key === "r" || event.key === "R") {
        setRotation((value) => value + 90);
        return;
      }
      if (event.key === "f" || event.key === "F") {
        toggleFullscreen();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actualSize, assets.length, fit, index, onClose, onIndexChange, toggleFullscreen]);

  if (!asset || !descriptor) {
    return null;
  }

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 flex-col bg-neutral-950">
      <div className="pointer-events-none absolute top-2 left-3 z-10 flex items-center gap-2 text-[11px] text-white/45">
        <span className="max-w-[45vw] truncate">{asset.fileName}</span>
      </div>
      <div className="relative min-h-0 flex-1">
        <PreviewBody
          asset={asset}
          descriptor={descriptor}
          zoom={zoom}
          pan={pan}
          rotation={rotation}
          failed={failed}
          onPanChange={setPan}
          onReady={(size, rendered) => {
            setNatural(size);
            setBaseWidth((current) => current || rendered);
          }}
          onFail={() => setFailed(true)}
          onOpenExternal={onOpenExternal}
        />
      </div>
      <Toolbar
        index={index}
        total={assets.length}
        hasPrev={index > 0}
        hasNext={index < assets.length - 1}
        canZoom={canZoom}
        canRotate={canRotate}
        zoom={zoom}
        onZoomChange={(value) => {
          setZoom(value);
          if (value <= 1) {
            setPan({ x: 0, y: 0 });
          }
        }}
        onFit={fit}
        onActual={actualSize}
        onRotate={() => setRotation((value) => value + 90)}
        onFullscreen={toggleFullscreen}
        onClose={onClose}
        onPrev={() => onIndexChange(Math.max(0, index - 1))}
        onNext={() => onIndexChange(Math.min(assets.length - 1, index + 1))}
      />
    </div>
  );
}
