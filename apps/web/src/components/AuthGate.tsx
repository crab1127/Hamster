import { translate } from "@/i18n";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@hdm/ui/components/button";
import { getApiBaseUrl } from "@/api/client";
import {
  clearAuthToken,
  fetchAuthStatus,
  getAuthToken,
  setAuthToken,
} from "@/lib/authToken";
import { isTauri } from "@/lib/env";

/**
 * 独立部署启用 `HDM_AUTH_TOKEN` 时拦截首屏：输入口令后写入 Cookie + sessionStorage。
 * 桌面壳内嵌服务默认不鉴权，直接放行。
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(isTauri());
  const [required, setRequired] = useState(false);
  const [token, setToken] = useState(() => getAuthToken() ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isTauri()) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const base = await getApiBaseUrl();
        const status = await fetchAuthStatus(base);
        if (cancelled) {
          return;
        }
        setRequired(status.required);
        setReady(status.authenticated || !status.required);
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : translate("无法连接服务端"));
          setReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setError(translate("请输入访问口令"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setAuthToken(trimmed);
      const base = await getApiBaseUrl();
      const status = await fetchAuthStatus(base);
      if (!status.authenticated) {
        clearAuthToken();
        setError(translate("口令不正确"));
        return;
      }
      setRequired(status.required);
      setReady(true);
    } catch (cause) {
      clearAuthToken();
      setError(cause instanceof Error ? cause.message : translate("校验口令失败"));
    } finally {
      setBusy(false);
    }
  };

  if (!ready && required) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
        <form
          onSubmit={(event) => void submit(event)}
          className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-sm"
        >
          <h1 className="text-[17px] font-semibold">{translate("需要访问口令")}</h1>
          <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
            {translate("此服务启用了 HDM_AUTH_TOKEN。输入部署时配置的口令后继续。")}
          </p>
          <label className="mt-4 block text-[11px] font-medium text-muted-foreground" htmlFor="hdm-auth">
            {translate("访问口令")}
          </label>
          <input
            id="hdm-auth"
            type="password"
            autoFocus
            autoComplete="current-password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            className="mt-1.5 h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px] outline-none focus-visible:border-ring"
          />
          {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
          <Button type="submit" className="mt-4 w-full" disabled={busy}>
            {busy ? translate("校验中…") : translate("进入")}
          </Button>
        </form>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-[12px] text-muted-foreground">
        {error ?? translate("正在连接服务…")}
      </div>
    );
  }

  return <>{children}</>;
}
