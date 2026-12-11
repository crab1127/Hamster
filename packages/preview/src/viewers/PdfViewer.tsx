import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Loader2 } from "lucide-react";

// worker 必须走同源 URL：不走的话 pdf.js 会退化到主线程 + eval，
// 桌面端 CSP `script-src 'self'` 会直接拦下来。
GlobalWorkerOptions.workerSrc = workerSrc;

/**
 * PDF 预览。
 *
 * 页面**按需渲染**：几百页的文档一次性 canvas 会吃掉几个 G 显存。
 * 每页先用 `aspect-ratio` 占位撑出高度，进入可视区（提前 400px）才真正画。
 */
export function PdfViewer({ url, zoom }: { url: string; zoom: number }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError(null);

    const task = getDocument({ url });
    task.promise
      .then((loaded) => {
        if (cancelled) {
          return;
        }
        setDoc(loaded);
      })
      .catch((cause: unknown) => {
        if (cancelled) {
          return;
        }
        setError(cause instanceof Error ? cause.message : "PDF 解析失败");
      });

    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [url]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    observer.observe(element);
    setContainerWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  // 左右各 24px 内边距，再按倍率放大。
  const pageWidth = Math.max(120, containerWidth - 48) * zoom;

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 text-white/60">
        <p className="text-xs">PDF 打开失败</p>
        <p className="max-w-md text-center text-[11px] text-white/40">{error}</p>
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="h-full w-full overflow-auto bg-neutral-900">
      {!doc ? (
        <div className="flex h-full items-center justify-center gap-2 text-white/50">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          <span className="text-xs">正在解析 PDF…</span>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4 px-6 py-6">
          {Array.from({ length: doc.numPages }, (_, index) => (
            <PdfPage key={index} doc={doc} pageNumber={index + 1} width={pageWidth} />
          ))}
        </div>
      )}
    </div>
  );
}

function PdfPage({
  doc,
  pageNumber,
  width,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [aspect, setAspect] = useState(1.414);

  useEffect(() => {
    const element = hostRef.current;
    if (!element) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true);
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || width <= 0) {
      return;
    }
    let cancelled = false;
    let task: RenderTask | undefined;

    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) {
          return;
        }
        const base = page.getViewport({ scale: 1 });
        setAspect(base.height / base.width);

        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: (width * ratio) / base.width });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.display = "block";
        canvas.style.width = "100%";
        canvas.style.height = "auto";

        task = page.render({ canvas, viewport });
        await task.promise;
        if (cancelled) {
          return;
        }
        hostRef.current?.replaceChildren(canvas);
      } catch {
        // 渲染被取消或页面损坏：占位块留着，不打断整份文档。
      }
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNumber, visible, width]);

  return (
    <div
      ref={hostRef}
      className="shrink-0 overflow-hidden rounded-sm bg-white shadow-lg"
      style={{ width: `${width}px`, aspectRatio: `1 / ${aspect}` }}
    />
  );
}
