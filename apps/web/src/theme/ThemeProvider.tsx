import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTranslation } from "@hdm/i18n/react";
import {
  MODES,
  STORAGE_KEY,
  ThemeContext,
  systemPrefersDark,
  readStoredMode,
  persistThemeMode,
  useTheme,
  type ResolvedTheme,
  type ThemeMode,
} from "./theme";

/**
 * 双主题：默认跟随系统，用户可显式锁浅色 / 深色。
 *
 * 首帧的 class 由 `index.html` 的内联脚本（浏览器）或 `main.tsx` 的
 * `applyStoredTheme()`（桌面端，CSP 拦内联脚本）先打上，避免闪白；
 * 这里只负责后续切换与系统主题变化。
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  // resolved 在渲染期算出来，不在 effect 里 setState。
  const resolved: ResolvedTheme = mode === "system" ? (systemDark ? "dark" : "light") : mode;

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.style.colorScheme = resolved;
  }, [resolved]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* 存不下就只在本次会话生效 */
    }
    // 设置页与侧栏按钮走同一个入口，服务端值与本地不会分叉。
    void persistThemeMode(next);
  }, []);

  const value = useMemo(() => ({ mode, resolved, setMode }), [mode, resolved, setMode]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

const MODE_ICONS: Record<ThemeMode, typeof Monitor> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

/** 主题切换：点一次换一档（系统 → 浅色 → 深色 → 系统）。compact 用于最外层图标轨。 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation("app");
  const { mode, setMode } = useTheme();
  const Icon = MODE_ICONS[mode];
  const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  const label = t(`theme.${mode}`);
  const nextLabel = t(`theme.${next}`);

  return (
    <button
      type="button"
      onClick={() => setMode(next)}
      title={t("theme.toggleTitle", { mode: label, next: nextLabel })}
      aria-label={t("theme.toggleAria", { mode: label })}
      className={
        compact
          ? "flex size-10 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground"
          : "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground"
      }
    >
      <Icon className={compact ? "size-[18px] shrink-0" : "size-4 shrink-0"} aria-hidden />
      {!compact && <span className="truncate">{t("theme.sidebar", { mode: label })}</span>}
    </button>
  );
}
