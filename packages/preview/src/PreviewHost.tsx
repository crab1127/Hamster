import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Toolbar } from "./Toolbar";
import { resolvePreview, wantsZoom } from "./resolve";
import type { PreviewAsset, PreviewKind } from "./types";
import { ImageViewer } from "./viewers/ImageViewer";
import { AudioViewer, VideoViewer } from "./viewers/MediaViewer";
import { TextViewer } from "./viewers/TextViewer";
import { LinkViewer, UnsupportedViewer } from "./viewers/Fallback";

// 重依赖全部按需加载：不打开 PDF/Word/Excel 就一行都不下载。
const PdfViewer = lazy(() =>
  import("./viewers/PdfViewer").then((module) => ({ default: module.PdfViewer })),
);
const DocxViewer = lazy(() =>
  import("./viewers/DocxViewer").then((module) => ({ default: module.DocxViewer })),
);
const SheetViewer = lazy(() =>
  import("./viewers/SheetViewer").then((module) => ({ default: module.SheetViewer })),
);
const MarkdownViewer = lazy(() =>
  import("./viewers/MarkdownViewer").then((module) => ({ default: module.MarkdownViewer })),
);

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

function Loading({ label }: { label: string }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-white/50">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      <span className="text-xs">{label}</span>
    </div>
  );
}

interface BodyContext {
  asset: PreviewAsset;
  zoom: number;
  pan: { x: number; y: number };
  rotation: number;
  failed: boolean;
  onPanChange: (pan: { x: number; y: number }) => void;
  onReady: (natural: { width: number; height: number }, renderedWidth: number) => void;
  onFail: () => void;
  onOpenExternal?: (asset: PreviewAsset) => void;
}

/** 纯函数返回 JSX：不在渲染期“造组件”（React Compiler 不允许）。 */
function renderBody(kind: PreviewKind, ctx: BodyContext): ReactNode {
  const { asset, zoom, pan, rotation, failed, onOpenExternal } = ctx;

  if (failed) {
    return (
      <UnsupportedViewer
        asset={asset}
        reason="文件打不开，可能已被移动或删除"
        onOpenExternal={onOpenExternal}
      />
    );
  }

  // 摘录素材没有文件字节，正文直接来自详情字段。
  if (asset.kind === "text") {
    return (
      <div className="h-full w-full overflow-auto bg-neutral-950">
        <p className="mx-auto max-w-3xl px-8 py-8 text-[13px] leading-6 whitespace-pre-wrap break-words text-neutral-200">
          {asset.description ?? ""}
        </p>
      </div>
    );
  }

  // 有正文的链接 = 剪藏：正文可读，优先渲染正文而不是只给个跳转。
  if (asset.kind === "link" && asset.content) {
    return (
      <Suspense fallback={<Loading label="正在渲染正文…" />}>
        <MarkdownViewer markdown={asset.content} />
      </Suspense>
    );
  }

  switch (kind) {
    case "image":
      return (
        <ImageViewer
          src={asset.url}
          alt={asset.fileName}
          zoom={zoom}
          rotation={rotation}
          pan={pan}
          onPanChange={ctx.onPanChange}
          onReady={ctx.onReady}
          onError={ctx.onFail}
        />
      );
    case "video":
      return <VideoViewer src={asset.url} />;
    case "audio":
      return <AudioViewer src={asset.url} fileName={asset.fileName} />;
    case "pdf":
      return (
        <Suspense fallback={<Loading label="正在加载 PDF…" />}>
          <PdfViewer url={asset.url} zoom={zoom} />
        </Suspense>
      );
    case "word":
      return (
        <Suspense fallback={<Loading label="正在加载文档…" />}>
          <DocxViewer url={asset.url} />
        </Suspense>
      );
    case "sheet":
      return (
        <Suspense fallback={<Loading label="正在加载表格…" />}>
          <SheetViewer url={asset.url} />
        </Suspense>
      );
    case "markdown":
      return (
        <Suspense fallback={<Loading label="正在渲染…" />}>
          <MarkdownViewer url={asset.url} />
        </Suspense>
      );
    case "text":
      return <TextViewer url={asset.url} />;
    case "link":
      return <LinkViewer asset={asset} />;
    default:
      return <UnsupportedViewer asset={asset} onOpenExternal={onOpenExternal} />;
  }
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
        {renderBody(kind, {
          asset,
          zoom,
          pan,
          rotation,
          failed,
          onPanChange: setPan,
          onReady: (size, rendered) => {
            setNatural(size);
            setBaseWidth((current) => current || rendered);
          },
          onFail: () => setFailed(true),
          onOpenExternal,
        })}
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
