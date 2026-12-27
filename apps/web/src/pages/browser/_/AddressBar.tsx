import { translate } from "@/i18n";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Search,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { canBookmarkAddress, useShortcutStore } from "./shortcutStore";

export interface AddressBarHandle {
  focusAddress: () => void;
  openFind: () => void;
}

interface AddressBarProps {
  address: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading?: boolean;
  zoom?: number;
  onAddressChange: (value: string) => void;
  onEditingChange?: (editing: boolean) => void;
  onZoomChange?: (zoom: number) => void;
  onFind?: (query: string, backwards: boolean) => void;
  onSubmit: (value: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  /** 首页 Tab 时禁用导航按钮 */
  homeMode?: boolean;
}

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.1;

export const AddressBar = forwardRef<AddressBarHandle, AddressBarProps>(
  function AddressBar(
    {
      address,
      canGoBack,
      canGoForward,
      loading,
      zoom = 1,
      onAddressChange,
      onEditingChange,
      onZoomChange,
      onFind,
      onSubmit,
      onBack,
      onForward,
      onReload,
      homeMode,
    },
    ref,
  ) {
    const [draft, setDraftState] = useState(address);
    const [draftAddress, setDraftAddress] = useState(address);
    // 地址随标签切换时，在渲染期对齐草稿，避免 effect 里的级联重渲染。
    if (draftAddress !== address) {
      setDraftAddress(address);
      setDraftState(address);
    }
    const setDraft = setDraftState;

    const [findOpenState, setFindOpen] = useState(false);
    const [findValueState, setFindValue] = useState("");
    // 首页标签没有查找能力：直接派生收起态，不靠 effect 回填。
    const findOpen = homeMode ? false : findOpenState;
    const findValue = homeMode ? "" : findValueState;
    const inputRef = useRef<HTMLInputElement>(null);
    const findRef = useRef<HTMLInputElement>(null);
    const findByUrl = useShortcutStore((s) => s.findByUrl);
    const addShortcut = useShortcutStore((s) => s.add);
    const removeShortcut = useShortcutStore((s) => s.remove);
    const bookmarked = useMemo(() => findByUrl(address), [findByUrl, address]);

    useEffect(() => {
      if (findOpen) findRef.current?.focus();
    }, [findOpen]);

    useImperativeHandle(
      ref,
      () => ({
        focusAddress: () => {
          setFindOpen(false);
          requestAnimationFrame(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
          });
        },
        openFind: () => {
          if (homeMode) return;
          setFindOpen(true);
        },
      }),
      [homeMode],
    );

    const closeFind = () => {
      setFindOpen(false);
      setFindValue("");
    };

    const toggleStar = () => {
      if (!canBookmarkAddress(address)) return;
      if (bookmarked) {
        removeShortcut(bookmarked.id);
        return;
      }
      addShortcut({ title: "", url: address });
    };

    const stepZoom = (delta: number) => {
      const next = Math.round((zoom + delta) * 100) / 100;
      onZoomChange?.(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next)));
    };

    const runFind = (backwards: boolean) => {
      if (!findValue.trim()) return;
      onFind?.(findValue, backwards);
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

        {findOpen ? (
          <form
            className="flex min-w-0 flex-1 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              runFind(false);
            }}
          >
            <div className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-full bg-muted/70 px-3 ring-1 ring-primary/30">
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={findRef}
                value={findValue}
                onChange={(e) => setFindValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    closeFind();
                  }
                }}
                placeholder={translate("在页面中查找")}
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/70"
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="button"
                aria-label={translate("向上查找")}
                title={translate("向上查找")}
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => runFind(true)}
              >
                <ChevronUp className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label={translate("向下查找")}
                title={translate("向下查找")}
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => runFind(false)}
              >
                <ChevronDown className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label={translate("关闭查找")}
                title={translate("关闭查找")}
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={closeFind}
              >
                <X className="size-3.5" />
              </button>
            </div>
          </form>
        ) : (
          <form
            className="flex min-w-0 flex-1 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit(draft);
            }}
          >
            <div className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-full bg-muted/70 px-3 ring-1 ring-transparent transition-shadow focus-within:ring-primary/40">
              <input
                ref={inputRef}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  onEditingChange?.(true);
                  onAddressChange(e.target.value);
                }}
                onFocus={() => {
                  if (document.activeElement === inputRef.current) {
                    onEditingChange?.(true);
                  }
                }}
                onBlur={() => onEditingChange?.(false)}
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
                  // 阻止输入框失焦，避免点收藏时丢弃正在编辑的地址
                  onMouseDown={(e) => e.preventDefault()}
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
        )}

        {!homeMode ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton
              label={translate("查找")}
              disabled={!onFind}
              onClick={() => setFindOpen((v) => !v)}
            >
              <Search className="size-3.5" />
            </IconButton>
            <IconButton
              label={translate("缩小")}
              disabled={zoom <= ZOOM_MIN + 0.001}
              onClick={() => stepZoom(-ZOOM_STEP)}
            >
              <ZoomOut className="size-3.5" />
            </IconButton>
            <button
              type="button"
              aria-label={translate("重置缩放")}
              title={translate("重置缩放")}
              onClick={() => onZoomChange?.(1)}
              className="h-7 min-w-11 rounded-md px-1 text-[11px] tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {Math.round(zoom * 100)}%
            </button>
            <IconButton
              label={translate("放大")}
              disabled={zoom >= ZOOM_MAX - 0.001}
              onClick={() => stepZoom(ZOOM_STEP)}
            >
              <ZoomIn className="size-3.5" />
            </IconButton>
          </div>
        ) : null}
      </div>
    );
  },
);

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
