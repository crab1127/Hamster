import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

/** 只读前 2MB：再大的日志文件读全量会把标签页拖死。 */
const MAX_BYTES = 2 * 1024 * 1024;

type State =
  | { status: "loading" }
  | { status: "ready"; text: string; truncated: boolean }
  | { status: "error"; message: string };

/**
 * 纯文本 / 源码预览。
 *
 * 用 Range 只取前 2MB 而不是整文件：服务端 `/content` 已经支持单段 Range，
 * 一个 200MB 的日志直接 `text()` 会先卡住主线程再 OOM。
 */
export function TextViewer({ url }: { url: string }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });

    void fetch(url, {
      signal: controller.signal,
      headers: { Range: `bytes=0-${MAX_BYTES - 1}` },
    })
      .then(async (response) => {
        if (!response.ok && response.status !== 206) {
          throw new Error(`HTTP ${response.status}`);
        }
        const text = await response.text();
        if (controller.signal.aborted) {
          return;
        }
        const truncated =
          response.status === 206 ||
          text.length >= MAX_BYTES ||
          (response.headers.get("content-length") ?? "0") === String(MAX_BYTES);
        setState({ status: "ready", text, truncated });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({ status: "error", message: error instanceof Error ? error.message : "读取失败" });
      });

    return () => controller.abort();
  }, [url]);

  if (state.status === "loading") {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-white/60">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        <span className="text-xs">读取中…</span>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex h-full items-center justify-center text-xs text-white/60">
        文本读取失败：{state.message}
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-auto bg-neutral-950">
      <pre className="min-h-full whitespace-pre-wrap break-words px-6 py-5 font-mono text-[12px] leading-5 text-neutral-200">
        {state.text}
      </pre>
      {state.truncated && (
        <p className="border-t border-white/10 px-6 py-2 text-[11px] text-white/40">
          文件较大，只显示前 2 MB
        </p>
      )}
    </div>
  );
}
