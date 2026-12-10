import { useEffect, useState, type ComponentType } from "react";
import { Navigate, useLocation } from "react-router-dom";
// import { redirectToLogin } from "@/lib/redirect-to-login";
// import { useAuthStore } from "@/store/auth-store";
import { LazyLoading } from "./lazy-loading";
import { useKeepAliveActive, useKeepAliveReport } from "./keepAlive";

export type PageMeta = {
  title?: string;
  login?: boolean;
  role?: string[];
  permissions?: string[];
  /** 为 true 时，离开路由后由 KeepAliveOutlet 隐藏保留，不卸载。 */
  keepAlive?: boolean;
};

type PageModule = {
  default: ComponentType;
  meta?: PageMeta;
};

type DefaultPage = {
  login?: string;
  "403"?: string;
  "404"?: string;
};

type ProtectedRouteProps = {
  componentImporter: () => Promise<unknown>;
  path?: string;
  defaultPage?: DefaultPage;
};

type LoadedPage = {
  path: string;
  component: ComponentType | null;
  meta: PageMeta;
  error: string;
};

const emptyPage = (path: string): LoadedPage => ({
  path,
  component: null,
  meta: {},
  error: "",
});

type CurrentUser = {
  roles?: string[];
  permissions?: string[];
};

function currentUser(): CurrentUser | null {
  // 登录态尚未接入，先用函数返回避免 const 被收窄成 null。
  return null;
}

export default function ProtectedRoute({
  componentImporter,
  path = "",
  defaultPage,
}: ProtectedRouteProps) {
  const user = currentUser();
  const loaded = true;
  const [page, setPage] = useState<LoadedPage>(() => emptyPage(path));
  const location = useLocation();
  const current = page.path === path ? page : emptyPage(path);
  const keepAliveActive = useKeepAliveActive();
  // 仅前台页计入「当前是否要 keep」；后台页已在离开时写入 include 名单。
  useKeepAliveReport(
    path || location.pathname,
    Boolean(current.meta.keepAlive && current.component && keepAliveActive),
  );

  useEffect(() => {
    let cancelled = false;

    componentImporter()
      .then((loadedModule) => {
        if (cancelled) return;
        const next = loadedModule as PageModule;
        if (!next.default) throw new Error("页面没有默认导出");
        setPage({
          path,
          component: next.default,
          meta: next.meta ?? {},
          error: "",
        });
        if (next.meta?.title) document.title = next.meta.title;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : "";
        setPage({
          path,
          component: null,
          meta: {},
          error: `页面加载失败${message ? `：${message}` : ""}`,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [componentImporter, path]);

  const missingRole =
    current.meta.role &&
    current.meta.role.length > 0 &&
    !current.meta.role.some((role) => user?.roles?.includes(role));
  const missingPermission =
    current.meta.permissions &&
    current.meta.permissions.length > 0 &&
    !current.meta.permissions.every((permission) => user?.permissions?.includes(permission));
  const needsLogin = Boolean(current.meta.login && !user);

  useEffect(() => {
    if (!loaded || !current.component || !needsLogin) return;
    // redirectToLogin(`${location.pathname}${location.search}`);
  }, [loaded, current.component, needsLogin, location.pathname, location.search]);

  if (current.error) {
    return <div className="p-6 text-sm">{current.error}</div>;
  }

  if (!loaded || !current.component) {
    return <LazyLoading message="正在加载页面和验证权限..." />;
  }

  if (needsLogin) return null;

  if (missingRole || missingPermission) {
    const reason = missingRole
      ? `需要角色: ${current.meta.role?.join(", ")}`
      : `需要权限: ${current.meta.permissions?.join(", ")}`;
    return (
      <Navigate
        to={defaultPage?.["403"] || "/403"}
        state={{ reason }}
        replace
      />
    );
  }

  const Page = current.component;
  return <Page />;
}
