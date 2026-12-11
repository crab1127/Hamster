import { useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import { Loader2 } from "lucide-react";

/**
 * Word（.docx）预览。
 *
 * `docx-preview` 直接往容器里塞 DOM，所以容器必须是常驻节点、由我们自己清空，
 * 不能交给 React 管子节点。`useBase64URL` 让图片内联成 data URL，
 * 避免产生 blob: 地址（桌面端 CSP 对 blob 是收紧的）。
 */
export function DocxViewer({ url }: { url: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setState("loading");
    setError(null);

    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const blob = await response.blob();
        const host = hostRef.current;
        if (cancelled || !host) {
          return;
        }
        host.replaceChildren();
        await renderAsync(blob, host, undefined, {
          className: "docx",
          inWrapper: true,
          breakPages: true,
          experimental: true,
          useBase64URL: true,
        });
        if (!cancelled) {
          setState("ready");
        }
      } catch (cause) {
        if (cancelled) {
          return;
        }
        setError(cause instanceof Error ? cause.message : "文档解析失败");
        setState("error");
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url]);

  return (
    <div className="relative h-full w-full overflow-auto bg-neutral-800">
      <div ref={hostRef} className="docx-host mx-auto w-fit py-6" />
      {state === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-neutral-800 text-white/60">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          <span className="text-xs">正在解析文档…</span>
        </div>
      )}
      {state === "error" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-neutral-800 text-white/60">
          <p className="text-xs">文档打开失败</p>
          <p className="max-w-md text-center text-[11px] text-white/40">{error}</p>
        </div>
      )}
    </div>
  );
}
