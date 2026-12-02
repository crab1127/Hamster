/**
 * 自动路由生成器
 * 根据 pages 文件夹结构自动生成路由配置
 *
 * 文件名对标 Next.js Pages Router：
 * - [id].tsx        → /:id
 * - [...slug].tsx   → /* ，至少一段，空段去 /404
 * - [[...slug]].tsx → /* ，零段或多段
 * - (group) 目录不进 URL
 * - _ 开头的段不进路由（_layout.tsx 除外，只做布局）
 *
 * 同样识别 .jsx。
 */

const OPTIONAL_SPLAT = /^\[\[\.\.\.([A-Za-z_][\w]*)\]\]$/;
const REQUIRED_SPLAT = /^\[\.\.\.([A-Za-z_][\w]*)\]$/;
const PARAM = /^\[([A-Za-z_][\w]*)\]$/;
const ROUTE_GROUP = /^\([^/]+\)$/;
const PAGE_EXT = /\.(tsx|jsx)$/;

export type PageLoader = () => Promise<unknown>;

export type SplatInfo = {
  name: string;
  optional: boolean;
};

export type AppRoute = {
  path?: string;
  index?: true;
  element: PageLoader | `navigate:${string}`;
  splat?: SplatInfo;
  children?: AppRoute[];
};

type ParsedRoute = {
  path: string;
  splat: SplatInfo | null;
};

/**
 * 获取所有页面文件并生成路由配置
 */
export function generateRoutes(
  pages: Record<string, PageLoader>,
  defaultHomePage?: string,
): AppRoute[] {
  const routes: AppRoute[] = [];
  const layoutRoutes = new Map<string, AppRoute>();

  const layoutFiles: Record<string, PageLoader> = {};
  const pageFiles: Record<string, PageLoader> = {};

  Object.keys(pages).forEach((path) => {
    const loader = pages[path];
    if (!loader) return;
    if (isLayoutFile(path)) {
      layoutFiles[path] = loader;
    } else {
      pageFiles[path] = loader;
    }
  });

  Object.keys(layoutFiles).forEach((path) => {
    const loader = layoutFiles[path];
    if (!loader) return;
    const route = createLayoutRouteFromPath(path, loader);
    if (route) {
      layoutRoutes.set(route.path ?? "/", route);
    }
  });

  Object.keys(pageFiles).forEach((path) => {
    const loader = pageFiles[path];
    if (!loader) return;
    const route = createRouteFromPath(path, loader);
    if (route) {
      const parentPath = getParentPath(route.path);
      if (parentPath && layoutRoutes.has(parentPath)) {
        const layoutRoute = layoutRoutes.get(parentPath);
        if (layoutRoute) {
          if (!layoutRoute.children) {
            layoutRoute.children = [];
          }
          layoutRoute.children.push(route);
        }
      } else {
        routes.push(route);
      }
    }
  });

  layoutRoutes.forEach((layoutRoute) => {
    if (layoutRoute.children && layoutRoute.children.length > 0) {
      const target = layoutRoute.children.find(
        (child): child is AppRoute & { path: string } =>
          !child.splat && typeof child.path === "string",
      );
      if (target) {
        layoutRoute.children.unshift({
          index: true,
          element: `navigate:${target.path}`,
        });
      }
    }
    routes.push(layoutRoute);
  });

  if (defaultHomePage) {
    const hasRootRoute = routes.some((route) => route.path === "/");
    if (!hasRootRoute) {
      routes.unshift({
        path: "/",
        element: `navigate:${defaultHomePage}`,
      });
    }
  } else {
    const hasIndexRoute = routes.some((route) => route.path === "/index");
    if (hasIndexRoute) {
      routes.unshift({
        path: "/",
        element: "navigate:/index",
      });
    }
  }

  const has404PageRoute = routes.some((route) => route.path === "/404");
  const hasWildcardRoute = routes.some((route) => route.path === "*");

  if (!has404PageRoute && !hasWildcardRoute) {
    routes.push({
      path: "*",
      element: "navigate:/404",
    });
  }

  // 404 页面本身挂在 * 上。再挂一条 /404，空的 [...slug] 跳过来时不会被根上的 /* 抢走。
  const notFound = routes.find(
    (route) => route.path === "*" && typeof route.element !== "string",
  );
  if (notFound && !routes.some((route) => route.path === "/404")) {
    routes.push({
      path: "/404",
      element: notFound.element,
    });
  }

  return routes.sort(
    (a, b) => getPathDepth(b.path) - getPathDepth(a.path),
  );
}

/**
 * 计算路径深度
 */
function getPathDepth(path = "") {
  return path === "/" ? 1 : path.split("/").filter(Boolean).length;
}

function stripPagesPrefix(filePath: string) {
  return filePath
    .replace(/\\/g, "/")
    .replace("../pages/", "")
    .replace("./pages/", "");
}

function isLayoutFile(filePath: string) {
  const relative = stripPagesPrefix(filePath);
  return /(?:^|\/)_layout\.(tsx|jsx)$/.test(relative);
}

/**
 * 把 pages 下的相对路径解析成 React Router 路径。
 * 非法文件（私有段、通配不在末尾、不认识的括号）返回 null。
 */
function parseRoutePath(
  filePath: string,
  { layout }: { layout: boolean },
): ParsedRoute | null {
  let relative = stripPagesPrefix(filePath);
  if (layout) {
    relative = relative
      .replace(/\/_layout\.(tsx|jsx)$/, "")
      .replace(/^_layout\.(tsx|jsx)$/, "");
  } else {
    relative = relative.replace(PAGE_EXT, "");
  }

  const rawSegments = relative.split("/").filter(Boolean);
  if (rawSegments.some((segment) => segment.startsWith("_"))) {
    return null;
  }

  const segments: string[] = [];
  let splat: SplatInfo | null = null;

  for (const segment of rawSegments) {
    if (ROUTE_GROUP.test(segment)) {
      continue;
    }

    const optionalSplat = segment.match(OPTIONAL_SPLAT);
    if (optionalSplat?.[1]) {
      splat = { name: optionalSplat[1], optional: true };
      segments.push("*");
      continue;
    }

    const requiredSplat = segment.match(REQUIRED_SPLAT);
    if (requiredSplat?.[1]) {
      splat = { name: requiredSplat[1], optional: false };
      segments.push("*");
      continue;
    }

    const param = segment.match(PARAM);
    if (param?.[1]) {
      segments.push(`:${param[1]}`);
      continue;
    }

    if (segment.includes("[") || segment.includes("]")) {
      return null;
    }

    segments.push(segment);
  }

  const splatCount = segments.filter((segment) => segment === "*").length;
  if (splatCount > 1 || (splat && segments[segments.length - 1] !== "*")) {
    return null;
  }

  return {
    path: segments.length === 0 ? "/" : `/${segments.join("/")}`,
    splat,
  };
}

function routeFromParsed(
  parsed: ParsedRoute | null,
  componentImporter: PageLoader,
): AppRoute | null {
  if (!parsed) return null;

  if (parsed.path === "/404" && !parsed.splat) {
    return {
      path: "*",
      element: componentImporter,
    };
  }

  const route: AppRoute = {
    path: parsed.path,
    element: componentImporter,
  };
  if (parsed.splat) {
    route.splat = parsed.splat;
  }
  return route;
}

/**
 * 根据文件路径创建布局路由配置
 */
function createLayoutRouteFromPath(
  filePath: string,
  componentImporter: PageLoader,
): AppRoute | null {
  const route = routeFromParsed(
    parseRoutePath(filePath, { layout: true }),
    componentImporter,
  );
  if (!route) return null;
  route.children = [];
  return route;
}

/**
 * 根据文件路径创建路由配置
 */
function createRouteFromPath(
  filePath: string,
  componentImporter: PageLoader,
): AppRoute | null {
  if (isLayoutFile(filePath)) return null;
  return routeFromParsed(
    parseRoutePath(filePath, { layout: false }),
    componentImporter,
  );
}

/**
 * 获取路由的父级路径
 */
function getParentPath(path?: string) {
  if (!path || path === "/" || path === "*") return null;

  const parts = path.split("/").filter(Boolean);
  if (parts.length <= 1) return "/";

  parts.pop();
  return "/" + parts.join("/");
}
