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

export type DefaultPage = {
  index?: string;
  login?: string;
  "403"?: string;
  "404"?: string;
};

/** [...slug] 匹配到零段时离开该页，交给 /404。[[...slug]] 不走这里。 */
function RequiredSplat({ children }: { children: ReactNode }) {
  const rest = useParams()["*"];
  if (!rest) return <Navigate to="/404" replace />;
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

function pageElement(route: AppRoute, defaultPage?: DefaultPage) {
  if (isNavigateElement(route.element)) {
    return null;
  }

  const page = (
    <ProtectedRoute
      componentImporter={route.element}
      path={route.path}
      defaultPage={defaultPage}
    />
  );
  if (route.splat && !route.splat.optional) {
    return <RequiredSplat>{page}</RequiredSplat>;
  }
  return page;
}

/**
 * 递归渲染路由的辅助函数
 */
function renderRoute(
  route: AppRoute,
  index: number,
  defaultPage?: DefaultPage,
) {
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
      element={pageElement(route, defaultPage)}
    >
      {route.children?.map((childRoute, childIndex) =>
        renderNestedRoute(childRoute, childIndex, defaultPage),
      )}
    </Route>
  );
}

/**
 * 递归渲染嵌套路由的辅助函数
 */
function renderNestedRoute(
  route: AppRoute,
  index: number,
  defaultPage?: DefaultPage,
) {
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
        element={pageElement(route, defaultPage)}
      />
    );
  }

  return (
    <Route
      key={route.path || `nested-${index}`}
      path={route.path}
      element={pageElement(route, defaultPage)}
    >
      {route.children?.map((childRoute, childIndex) =>
        renderNestedRoute(childRoute, childIndex, defaultPage),
      )}
    </Route>
  );
}

export let go: NavigateFunction;

/**
 * 应用路由器组件
 * path.index: 默认首页
 * path.404: 404 页面路径
 * path.403: 403 页面路径
 * path.login: 登录页面路径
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
      {routes.map((route, index) => renderRoute(route, index, defaultPage))}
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

