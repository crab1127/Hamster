import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Loader2 } from "lucide-react";

const ARTICLE_CLASS =
  "mx-auto max-w-3xl px-8 py-8 text-[13px] leading-6 break-words text-neutral-800 " +
  "[&_a]:text-blue-600 [&_a]:underline " +
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-4 [&_blockquote]:text-neutral-500 " +
  "[&_code]:rounded [&_code]:bg-neutral-100 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] " +
  "[&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold " +
  "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold " +
  "[&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold " +
  "[&_hr]:my-5 [&_hr]:border-neutral-200 " +
  "[&_img]:my-3 [&_img]:max-w-full [&_img]:rounded " +
  "[&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 " +
  "[&_p]:my-2.5 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-neutral-100 [&_pre]:p-3 " +
  "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-neutral-200 [&_td]:px-2 [&_td]:py-1 " +
  "[&_th]:border [&_th]:border-neutral-200 [&_th]:bg-neutral-50 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left " +
  "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6";

/**
 * Markdown：白纸黑字更像「看文档」，所以不跟随深色画布。
 *
 * 两种来源：剪藏正文直接给字符串，`.md` 文件给 URL 走 Range 拉取（上限 2MB）。
 */
export function MarkdownViewer({ markdown, url }: { markdown?: string; url?: string }) {
  const [fetched, setFetched] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (markdown !== undefined || !url) {
      return;
    }
    const controller = new AbortController();
    setFetched(null);
    setError(null);

    void fetch(url, { signal: controller.signal, headers: { Range: "bytes=0-2097151" } })
      .then(async (response) => {
        if (!response.ok && response.status !== 206) {
          throw new Error(`HTTP ${response.status}`);
        }
        const text = await response.text();
        if (!controller.signal.aborted) {
          setFetched(text);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "读取失败");
        }
      });

    return () => controller.abort();
  }, [markdown, url]);

  const source = markdown ?? fetched;

  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-white/60">
        正文读取失败：{error}
      </div>
    );
  }
  if (source === null || source === undefined) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-white/50">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        <span className="text-xs">正在读取…</span>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-auto bg-white">
      <article className={ARTICLE_CLASS}>
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{source}</ReactMarkdown>
      </article>
    </div>
  );
}
