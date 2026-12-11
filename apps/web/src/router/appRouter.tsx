import { useLayoutEffect, type ReactNode } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  type NavigateFunction,
} from "react-router-dom";
import {
  generateRoutes,
  type AppRoute,
  type PageLoader,
} from "./routeGenerator";
import ProtectedRoute from "./protectedRoute";
import NotFound from "@/components/NotFound";

export type DefaultPage = {
  index?: string;
  login?: string;
};

/** [...slug] 匹配到零段时就地渲染 404，不跳转。[[...slug]] 不走这里。 */
function RequiredSplat({ children }: { children: ReactNode }) {
  const rest = useParams()["*"];
  if (!rest) return <NotFound />;
  return children;
}

/**
 * 默认页重定向保留 query string。
 *
 * 素材库把搜索/筛选写进 URL（`?q=&type=...`），如果这里用裸路径重定向，
 * 打开 `/` 或复制带条件的链接会先跳一次默认首页，参数被丢掉、筛选静默失效。
 */
function RedirectKeepingSearch({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate to={{ pathname: to, search: location.search, hash: location.hash }} replace />;
}

function isNavigateElement(
  element: AppRoute["element"],
): element is `navigate:${string}` {
  return typeof element === "string" && element.startsWith("navigate:");
}

function pageElement(route: AppRoute) {
  if (isNavigateElement(route.element)) {
    return null;
  }

  const page = (
    <ProtectedRoute componentImporter={route.element} path={route.path} />
  );
  if (route.splat && !route.splat.optional) {
    return <RequiredSplat>{page}</RequiredSplat>;
  }
  return page;
}

/**
 * 递归渲染路由的辅助函数
 */
function renderRoute(route: AppRoute, index: number) {
  if (isNavigateElement(route.element)) {
    const redirectTo = route.element.replace("navigate:", "");
    return (
      <Route
        key={route.path || `index-${index}`}
        index
        element={<RedirectKeepingSearch to={redirectTo} />}
      />
    );
  }

  return (
    <Route
      key={route.path || index}
      path={route.path}
      element={pageElement(route)}
    >
      {route.children?.map((childRoute, childIndex) =>
        renderNestedRoute(childRoute, childIndex),
      )}
      {/* layout 自己的兜底：未知子路径在本布局的 Outlet 里渲染 404，不脱壳全屏 */}
      {route.children && <Route path="*" element={<NotFound />} />}
    </Route>
  );
}

/**
 * 递归渲染嵌套路由的辅助函数
 */
function renderNestedRoute(route: AppRoute, index: number) {
  // 目录首页（如 collect/index.tsx）挂在模块 layout 下时是 `index: true`，必须传给 <Route index />。
  if (route.index) {
    if (isNavigateElement(route.element)) {
      const redirectTo = route.element.replace("navigate:", "");
      return (
        <Route
          key={`nested-index-${index}`}
          index
          element={<RedirectKeepingSearch to={redirectTo} />}
        />
      );
    }
    return (
      <Route
        key={`nested-index-${index}`}
        index
        element={pageElement(route)}
      />
    );
  }

  return (
    <Route
      key={route.path || `nested-${index}`}
      path={route.path}
      element={pageElement(route)}
    >
      {route.children?.map((childRoute, childIndex) =>
        renderNestedRoute(childRoute, childIndex),
      )}
      {route.children && <Route path="*" element={<NotFound />} />}
    </Route>
  );
}

export let go: NavigateFunction;

/**
 * 应用路由器组件
 * defaultPage.index: 默认首页
 * defaultPage.login: 登录页面路径
 * 403/404 不再是路由页面，权限不足与未知地址就地渲染对应组件。
 */
export function AppRouter({
  pages,
  defaultPage,
}: {
  pages: Record<string, PageLoader>;
  defaultPage?: DefaultPage;
}) {
  const navigate = useNavigate();
  useLayoutEffect(() => {
    go = navigate;
  }, [navigate]);
  const routes = generateRoutes(pages, defaultPage?.index);
  return (
    <Routes>
      {routes.map((route, index) => renderRoute(route, index))}
    </Routes>
  );
}

export const back = () => {
  if (window.history.length > 2) {
    go(-1);
  } else {
    go("/");
  }
};

