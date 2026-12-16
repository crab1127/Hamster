/**
 * 独立部署口令（`HDM_AUTH_TOKEN`）。
 *
 * 同时写入 sessionStorage 与同源 Cookie：`fetch` 走 Bearer；
 * `EventSource` / `<img>` 只能靠 Cookie 自动带上。
 */

import { translate } from "@/i18n";

const STORAGE_KEY = "hdm-auth-token";
export const AUTH_COOKIE = "hdm_auth";

export function getAuthToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const fromStorage = sessionStorage.getItem(STORAGE_KEY)?.trim();
  if (fromStorage) {
    return fromStorage;
  }
  return readCookie(AUTH_COOKIE);
}

export function setAuthToken(token: string): void {
  const trimmed = token.trim();
  sessionStorage.setItem(STORAGE_KEY, trimmed);
  document.cookie = `${AUTH_COOKIE}=${encodeURIComponent(trimmed)}; path=/; SameSite=Strict`;
}

export function clearAuthToken(): void {
  sessionStorage.removeItem(STORAGE_KEY);
  document.cookie = `${AUTH_COOKIE}=; path=/; Max-Age=0; SameSite=Strict`;
}

/** 给 `fetch` 用的鉴权头；无口令时返回空对象。 */
export function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  if (!token) {
    return {};
  }
  return {
    Authorization: `Bearer ${token}`,
    "X-HDM-Token": token,
  };
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

export type AuthStatus = {
  required: boolean;
  authenticated: boolean;
};

export async function fetchAuthStatus(baseUrl: string): Promise<AuthStatus> {
  const response = await fetch(`${baseUrl}/api/auth/status`, {
    headers: authHeaders(),
    credentials: "same-origin",
  });
  if (!response.ok) {
    throw new Error(translate("无法确认服务端鉴权状态"));
  }
  return (await response.json()) as AuthStatus;
}
