import { translate } from "@/i18n";
import { useEffect, useState, type FormEvent } from "react";
import { Globe2, Loader2, X } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { describeError } from "@/lib/errors";

interface BoardLinkDialogProps {
  onClose: () => void;
  onCreate: (url: string, title?: string) => Promise<void>;
}

/** 补全协议并校验 http(s) 链接；不合法返回 null。 */
function normalizeUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) {
    value = `https://${value}`;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 新建链接类型节点：先在素材库建/复用 link 素材，再落到画布中央。 */
export function BoardLinkDialog({ onClose, onCreate }: BoardLinkDialogProps) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const normalized = normalizeUrl(url);
    if (!normalized) {
      setError(translate("请输入有效的链接地址"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onCreate(normalized, title.trim() || undefined);
      onClose();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={translate("添加链接节点")}
        onSubmit={(event) => void submit(event)}
        className="w-[min(92vw,440px)] overflow-hidden rounded-2xl border border-border bg-background shadow-2xl"
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Globe2 className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold leading-5">{translate("添加链接节点")}</p>
            <p className="truncate text-[10px] leading-3 text-muted-foreground">
              {translate("链接会同时存入当前素材库，同一网址会复用同一条素材。")}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={translate("关闭")}
            title={translate("关闭")}
            onClick={onClose}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </header>

        <div className="space-y-3 px-4 py-4">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {translate("链接地址")}
            </span>
            <input
              autoFocus
              value={url}
              inputMode="url"
              placeholder="https://example.com"
              aria-label={translate("链接地址")}
              onChange={(event) => {
                setUrl(event.target.value);
                if (error) setError(null);
              }}
              className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {translate("标题（可选）")}
            </span>
            <input
              value={title}
              placeholder={translate("留空时使用网页标题或域名")}
              aria-label={translate("标题（可选）")}
              onChange={(event) => setTitle(event.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring"
            />
          </label>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
        </div>

        <footer className="flex items-center justify-end gap-1.5 border-t border-border bg-muted/30 px-4 py-2.5">
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onClose}>
            {translate("取消")}
          </Button>
          <Button type="submit" size="sm" disabled={pending || !url.trim()}>
            {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {pending ? translate("添加中…") : translate("添加链接")}
          </Button>
        </footer>
      </form>
    </div>
  );
}
