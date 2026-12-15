import { translate } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  Star,
} from "lucide-react";
import { canBookmarkAddress, useShortcutStore } from "./shortcutStore";

interface AddressBarProps {
  address: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading?: boolean;
  onAddressChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  /** 首页 Tab 时禁用导航按钮 */
  homeMode?: boolean;
}

export function AddressBar({
  address,
  canGoBack,
  canGoForward,
  loading,
  onAddressChange,
  onSubmit,
  onBack,
  onForward,
  onReload,
  homeMode,
}: AddressBarProps) {
  const [draft, setDraft] = useState(address);
  const items = useShortcutStore((s) => s.items);
  const addShortcut = useShortcutStore((s) => s.add);
  const removeShortcut = useShortcutStore((s) => s.remove);
  const bookmarked = useMemo(
    () => useShortcutStore.getState().findByUrl(address),
    [items, address],
  );

  useEffect(() => {
    setDraft(address);
  }, [address]);

  const toggleStar = () => {
    if (!canBookmarkAddress(address)) return;
    if (bookmarked) {
      removeShortcut(bookmarked.id);
      return;
    }
    addShortcut({ title: "", url: address });
  };

  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/50 px-2.5">
      <div className="flex items-center gap-0.5">
        <IconButton
          label={translate("后退")}
          disabled={homeMode || !canGoBack}
          onClick={onBack}
        >
          <ArrowLeft className="size-3.5" />
        </IconButton>
        <IconButton
          label={translate("前进")}
          disabled={homeMode || !canGoForward}
          onClick={onForward}
        >
          <ArrowRight className="size-3.5" />
        </IconButton>
        <IconButton
          label={translate("刷新")}
          disabled={homeMode}
          onClick={onReload}
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
        </IconButton>
      </div>

      <form
        className="flex min-w-0 flex-1 items-center"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(draft);
        }}
      >
        <div className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-full bg-muted/70 px-3 ring-1 ring-transparent transition-shadow focus-within:ring-primary/40">
          <input
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onAddressChange(e.target.value);
            }}
            placeholder={translate("搜索或输入网址")}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/70"
            spellCheck={false}
            autoComplete="off"
          />
          {!homeMode && canBookmarkAddress(address) ? (
            <button
              type="button"
              aria-label={bookmarked ? translate("取消收藏") : translate("收藏到快速访问")}
              title={bookmarked ? translate("取消收藏") : translate("收藏到快速访问")}
              className={
                "flex size-6 items-center justify-center rounded-full transition-colors " +
                (bookmarked
                  ? "text-amber-400"
                  : "text-muted-foreground hover:text-foreground")
              }
              onClick={toggleStar}
            >
              <Star
                className="size-3.5"
                fill={bookmarked ? "currentColor" : "none"}
              />
            </button>
          ) : null}
        </div>
      </form>
    </div>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
    >
      {children}
    </button>
  );
}
