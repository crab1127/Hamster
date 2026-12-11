import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { Loader2 } from "lucide-react";

interface SheetTable {
  name: string;
  table: string;
}

/** `sheet_to_html` 返回的是整份 HTML 文档，这里只取 `<table>` 本体再注入。 */
function extractTable(html: string): string {
  const match = /<table[\s\S]*<\/table>/i.exec(html);
  return match ? match[0] : html;
}

/** Excel / CSV 预览：多工作表用标签切换，表格由 SheetJS 直接转成 HTML。 */
export function SheetViewer({ url }: { url: string }) {
  const [sheets, setSheets] = useState<SheetTable[]>([]);
  const [active, setActive] = useState(0);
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
        const buffer = await response.arrayBuffer();
        if (cancelled) {
          return;
        }
        const workbook = XLSX.read(buffer, { type: "array" });
        const parsed = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          return {
            name,
            table: sheet ? extractTable(XLSX.utils.sheet_to_html(sheet)) : "",
          };
        });
        setSheets(parsed);
        setActive(0);
        setState("ready");
      } catch (cause) {
        if (cancelled) {
          return;
        }
        setError(cause instanceof Error ? cause.message : "表格解析失败");
        setState("error");
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url]);

  if (state === "loading") {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-white/60">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        <span className="text-xs">正在解析表格…</span>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 text-white/60">
        <p className="text-xs">表格打开失败</p>
        <p className="max-w-md text-center text-[11px] text-white/40">{error}</p>
      </div>
    );
  }

  const current = sheets[active];

  return (
    <div className="flex h-full w-full flex-col bg-neutral-900">
      {sheets.length > 1 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-white/10 px-3 py-1.5">
          {sheets.map((sheet, index) => (
            <button
              key={sheet.name}
              type="button"
              aria-pressed={index === active}
              onClick={() => setActive(index)}
              className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] transition-colors ${
                index === active
                  ? "bg-white/15 text-white"
                  : "text-white/55 hover:bg-white/10 hover:text-white/80"
              }`}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <div
          className="sheet-host w-fit min-w-full bg-white text-[12px] text-neutral-800
            [&_table]:border-collapse
            [&_td]:border [&_td]:border-neutral-200 [&_td]:px-2 [&_td]:py-1 [&_td]:whitespace-nowrap
            [&_th]:border [&_th]:border-neutral-200 [&_th]:bg-neutral-50 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold"
          // eslint-disable-next-line react/no-danger -- 内容来自用户本地文件，SheetJS 输出已做实体转义
          dangerouslySetInnerHTML={{ __html: current?.table ?? "" }}
        />
      </div>
    </div>
  );
}
