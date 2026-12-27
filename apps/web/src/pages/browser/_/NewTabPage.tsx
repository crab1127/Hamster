import { translate } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  getDefaultSearchEngine,
  useSearchEngineStore,
} from "./searchEngineStore";
import { useShortcutStore, type SiteShortcut } from "./shortcutStore";
import { isUrlLike, normalizeWebUrl, resolveNonUrlToSearch } from "./history/address";

/** 快捷站点图标：加载失败时退回首字母块 */
function ShortcutIcon({ item }: { item: SiteShortcut }) {
  const [broken, setBroken] = useState(false);

  if (item.faviconUrl && !broken) {
    return (
      <img
        src={item.faviconUrl}
        alt=""
        className="size-6 shrink-0 rounded-md"
        draggable={false}
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[11px] font-semibold text-primary">
      {item.title.slice(0, 1)}
    </span>
  );
}

interface NewTabPageProps {
  onOpenUrl: (url: string) => void;
  /** 是否当前激活的首页标签：激活时聚焦输入框，切走时清空搜索词 */
  active?: boolean;
}

export function NewTabPage({ onOpenUrl, active = true }: NewTabPageProps) {
  const [query, setQueryState] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const engines = useSearchEngineStore((s) => s.engines);
  const defaultId = useSearchEngineStore((s) => s.defaultId);
  const cycleDefault = useSearchEngineStore((s) => s.cycleDefault);
  const engine = engines.find((e) => e.id === defaultId) ?? getDefaultSearchEngine();
  // 必须订阅稳定引用的 items；sortedItems() 每次新建数组会触发 getSnapshot 死循环
  const items = useShortcutStore((s) => s.items);
  const shortcutList = useMemo(
    () => [...items].sort((a, b) => a.order - b.order),
    [items],
  );

  // 离开新标签页时清空搜索词：渲染期调整，避免 effect 内的级联更新。
  if (!active && query !== "") {
    setQueryState("");
  }
  const setQuery = setQueryState;

  useEffect(() => {
    if (active) {
      inputRef.current?.focus();
    }
  }, [active]);

  const submit = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const url = isUrlLike(trimmed)
      ? normalizeWebUrl(trimmed)
      : resolveNonUrlToSearch(trimmed);
    onOpenUrl(url);
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center overflow-auto bg-background px-6 pt-[18vh]">
      <form
        className="w-full max-w-[560px]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex h-12 items-center gap-3 rounded-full border border-primary/50 bg-card px-4 shadow-[0_0_0_3px] shadow-primary/10 transition-shadow focus-within:shadow-primary/20">
          <EngineBadge name={engine.name} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab") {
                e.preventDefault();
                cycleDefault();
              }
            }}
            placeholder={translate("输入关键词搜索 (tab键切换引擎)")}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground/75"
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      </form>

      <section className="mt-12 w-full max-w-[640px]">
        <div className="mb-4 flex items-center justify-between px-1">
          <h2 className="text-[13px] font-medium text-muted-foreground">
            {" "}{translate("快速访问")}{" "}</h2>
          <button
            type="button"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={translate("更多")}
            title={translate("管理快捷方式：在地址栏点星标添加")}
          >
            <MoreHorizontal className="size-4" />
          </button>
        </div>
        <div className="flex flex-wrap gap-3">
          {shortcutList.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onOpenUrl(item.url)}
              className="flex h-11 max-w-[200px] items-center gap-2.5 rounded-xl bg-muted/60 px-3.5 text-left transition-colors hover:bg-muted"
            >
              <ShortcutIcon item={item} />
              <span className="min-w-0 truncate text-[12.5px] text-foreground">
                {item.title}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function EngineBadge({ name }: { name: string }) {
  const letter = name.slice(0, 1).toUpperCase();
  const isBing = name.toLowerCase() === "bing";
  return (
    <span
      className={
        "flex size-7 shrink-0 items-center justify-center rounded-md text-[11px] font-bold " +
        (isBing
          ? "bg-[#008373] text-white"
          : "bg-primary/15 text-primary")
      }
      title={translate("{{p0}}（Tab 切换）", { p0: name })}
      aria-hidden
    >
      {isBing ? "b" : letter}
    </span>
  );
}
