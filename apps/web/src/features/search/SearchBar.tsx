import { useCallback, useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}

const DEBOUNCE_MS = 300;

/**
 * 搜索框：输入 300ms 静默后提交，回车立即提交，清空立即提交。
 *
 * 本地 `text` 与外部 `value` 双向同步，但只在“外部真的变了”时才回写，
 * 否则用户连续输入时会把刚打的字符冲掉（300ms 提交正好落在输入中途）。
 */
export function SearchBar({ value, onChange, placeholder, className }: SearchBarProps) {
  const [text, setText] = useState(value);
  const timerRef = useRef<number | null>(null);
  /** 最近一次向外提交的值，用来区分“外部变更”和“自己刚发出去的回声”。 */
  const emittedRef = useRef(value);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (value !== emittedRef.current) {
      emittedRef.current = value;
      setText(value);
    }
  }, [value]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const commit = useCallback(
    (next: string) => {
      clearTimer();
      const trimmed = next.trim();
      if (trimmed === emittedRef.current) {
        return;
      }
      emittedRef.current = trimmed;
      onChangeRef.current(trimmed);
    },
    [clearTimer],
  );

  const handleChange = useCallback(
    (next: string) => {
      setText(next);
      clearTimer();
      timerRef.current = window.setTimeout(() => commit(next), DEBOUNCE_MS);
    },
    [clearTimer, commit],
  );

  return (
    <div className={"relative " + (className ?? "")}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
        aria-hidden
      />
      <input
        type="search"
        value={text}
        placeholder={placeholder ?? "搜索文件名 / 描述 / 标签"}
        aria-label="搜索素材"
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(text);
          }
        }}
        className="h-9 w-full appearance-none rounded-lg border border-input bg-card pl-9 pr-8 text-xs shadow-sm outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 hover:border-muted-foreground/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => {
            setText("");
            commit("");
          }}
          className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
