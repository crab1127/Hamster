import { lazy, Suspense, useMemo, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { resolvePreview } from "./resolve";
import type { PreviewAsset, PreviewDescriptor, PreviewKind } from "./types";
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

const ZERO_PAN = { x: 0, y: 0 };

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
  reason?: string;
  onPanChange: (pan: { x: number; y: number }) => void;
  onReady: (natural: { width: number; height: number }, renderedWidth: number) => void;
  onFail: () => void;
  onOpenExternal?: (asset: PreviewAsset) => void;
}

/** 纯函数返回 JSX：不在渲染期“造组件”（React Compiler 不允许）。 */
function renderBody(kind: PreviewKind, ctx: BodyContext): ReactNode {
  const { asset, zoom, pan, rotation, failed, reason, onOpenExternal } = ctx;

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
      return <UnsupportedViewer asset={asset} reason={reason} onOpenExternal={onOpenExternal} />;
  }
}

export interface PreviewBodyProps {
  asset: PreviewAsset;
  /** 宿主已经算过一次判定就传进来，避免重复解析。 */
  descriptor?: PreviewDescriptor | null;
  zoom?: number;
  pan?: { x: number; y: number };
  rotation?: number;
  failed?: boolean;
  onPanChange?: (pan: { x: number; y: number }) => void;
  onReady?: (natural: { width: number; height: number }, renderedWidth: number) => void;
  onFail?: () => void;
  onOpenExternal?: (asset: PreviewAsset) => void;
}

/**
 * 只画预览内容，不带工具栏、快捷键与全屏壳。
 *
 * 双击预览的 `PreviewHost` 和右侧 Inspector 共用这一个入口：
 * 同一份格式判定、同一批 viewer，侧栏里不再自己维护「有没有画面」的格式清单。
 */
export function PreviewBody({
  asset,
  descriptor,
  zoom = 1,
  pan = ZERO_PAN,
  rotation = 0,
  failed = false,
  onPanChange = () => {},
  onReady = () => {},
  onFail = () => {},
  onOpenExternal,
}: PreviewBodyProps) {
  const resolved = useMemo(
    () => descriptor ?? (asset ? resolvePreview(asset) : null),
    [asset, descriptor],
  );
  if (!resolved) {
    return null;
  }

  return (
    <>
      {renderBody(resolved.kind, {
        asset,
        zoom,
        pan,
        rotation,
        failed,
        reason: resolved.reason,
        onPanChange,
        onReady,
        onFail,
        onOpenExternal,
      })}
    </>
  );
}
