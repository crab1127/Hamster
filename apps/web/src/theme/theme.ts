import { translate } from "@/i18n";
import { createContext, useContext } from "react";
import { getApiBaseUrl } from "@/api/client";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const STORAGE_KEY = "hdm.theme";
export const MODES: ThemeMode[] = ["system", "light", "dark"];

export interface ThemeContextValue {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function readStoredMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    /* 隐私模式读不到，按系统走 */
  }
  return "system";
}

export function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * 首帧主题：在 React 挂载前同步调用一次。
 *
 * `index.html` 里的内联脚本在浏览器里已经先跑过；桌面端 Tauri 的 CSP 是
 * `script-src 'self'`，内联脚本会被拦掉，所以这里补一次（幂等）。
 */
export function applyStoredTheme(): void {
  const mode = readStoredMode();
  const dark = mode === "dark" || (mode === "system" && systemPrefersDark());
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
}

/**
 * 把主题偏好同步到服务端 `app_settings`（设置页与侧栏按钮共用入口）。
 *
 * ThemeProvider 位于 QueryClientProvider 之外，这里用裸 fetch + `getApiBaseUrl()`
 * （桌面端端口由壳进程分配）；`/api/settings` 是全局路径，不需要库前缀。
 * 失败不影响本地切换——离线时本地仍是权威。
 */
export async function persistThemeMode(mode: ThemeMode): Promise<void> {
  try {
    const base = await getApiBaseUrl();
    await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: { "ui.theme_mode": mode } }),
    });
  } catch {
    // 服务未就绪 / 离线：localStorage 已写入，本次会话照常生效。
  }
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error(translate("useTheme 必须在 ThemeProvider 内使用"));
  }
  return value;
}
