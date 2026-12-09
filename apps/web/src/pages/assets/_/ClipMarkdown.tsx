import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/** 正文里的图片是 `mf-asset://<id>` 占位；渲染前换成服务端本地文件地址。 */
function resolveImages(markdown: string, baseUrl: string | null): string {
  if (!baseUrl) {
    return markdown;
  }
  return markdown.replace(
    /mf-asset:\/\/([0-9A-Za-z-]+)/g,
    (_match, id: string) => `${baseUrl}/api/assets/${encodeURIComponent(id)}/content`,
  );
}

const COMPONENTS: Components = {
  // 正文图通常很大：限高、懒加载。地址已经是本地服务，不再回原站。
  img: ({ src, alt }) => (
    <img
      src={typeof src === "string" ? src : undefined}
      alt={alt ?? ""}
      loading="lazy"
      className="my-2 max-h-80 w-auto max-w-full rounded border border-border object-contain"
    />
  ),
};

/**
 * 剪藏正文渲染（迭代 24）。
 *
 * 样式用 Tailwind 的子孙选择器写在这里，而不是往全局 CSS 加一套 `.prose`：
 * 全站只有这一处渲染 markdown，散出去反而难维护。
 */
export function ClipMarkdown({ markdown, baseUrl }: { markdown: string; baseUrl: string | null }) {
  return (
    <div
      className="text-xs leading-5 break-words text-foreground
        [&_a]:text-primary [&_a]:underline
        [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground
        [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[11px]
        [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-sm [&_h1]:font-semibold
        [&_h2]:mt-3 [&_h2]:mb-1.5 [&_h2]:text-[13px] [&_h2]:font-semibold
        [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-xs [&_h3]:font-semibold
        [&_hr]:my-3 [&_hr]:border-border
        [&_li]:my-0.5
        [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5
        [&_p]:my-2
        [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:text-[11px]
        [&_table]:my-2 [&_table]:w-full [&_table]:text-[11px]
        [&_td]:border [&_td]:border-border [&_td]:px-1.5 [&_td]:py-1
        [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-1.5 [&_th]:py-1 [&_th]:text-left
        [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5"
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {resolveImages(markdown, baseUrl)}
      </ReactMarkdown>
    </div>
  );
}
