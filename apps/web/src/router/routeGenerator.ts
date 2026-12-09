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
 * - name.@.tsx      → 同 URL，跳过全部祖先布局
 * - name.@N.tsx     → 同 URL，跳过 N 个祖先布局（按 layout 层数）
 *
 * 同样识别 .jsx。
 */

const OPTIONAL_SPLAT = /^\[\[\.\.\.([A-Za-z_][\w]*)\]\]$/;
const REQUIRED_SPLAT = /^\[\.\.\.([A-Za-z_][\w]*)\]$/;
const PARAM = /^\[([A-Za-z_][\w]*)\]$/;
const ROUTE_GROUP = /^\([^/]+\)$/;
const PAGE_EXT = /\.(tsx|jsx)$/;
/** 文件名后缀：`.@` 全跳过，`.@1` / `.@2` … 跳过 N 个祖先布局。 */
const NO_LAYOUT_MARK = /\.@(\d*)$/;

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
  /** 0 = 最近祖先；N = 再跳过 N 个 layout；Infinity = 全部跳过。 */
  skipLayouts: number;
  /**
   * `foo/index.tsx` 剥掉 index 后 path 为 `/foo`。
   * 若存在同路径 `_layout`，应挂成该 layout 的 index 子路由，而不是与 layout 抢同一 path。
   */
  dirIndex: boolean;
};

type PageRoute = AppRoute & { skipLayouts: number; dirIndex?: boolean };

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

  // 页面挂到**最近的祖先布局**上，而不是只认直接父目录。
  // 这样 `assets/collections/[id].tsx` 即使中间没有 `collections/_layout.tsx`，
  // 也能落在根 `_layout.tsx` 的应用壳里。
  // `name.@.tsx` / `name.@N.tsx` 可按层跳过祖先布局，URL 不变。
  Object.keys(pageFiles).forEach((path) => {
    const loader = pageFiles[path];
    if (!loader) return;
    const page = createRouteFromPath(path, loader);
    const pagePath = page?.path;
    if (!page || !pagePath) return;
    const { skipLayouts, dirIndex, ...route } = page;

    // 模块目录首页：`assets/index.tsx` + `assets/_layout.tsx` → layout 的 index 子路由。
    if (dirIndex) {
      const ownLayout = layoutRoutes.get(pagePath);
      if (ownLayout) {
        ensureChildren(ownLayout).push({
          index: true,
          element: route.element,
        });
        return;
      }
    }

    const ancestor = findAncestorLayout(pagePath, layoutRoutes, skipLayouts);
    if (ancestor) {
      const children = ensureChildren(ancestor.route);
      children.push({ ...route, path: toChildPath(pagePath, ancestor.base) });
    } else {
      routes.push(route);
    }
  });

  // 布局再按同样规则互相嵌套（浅的先进顶层），页面因此保持在 children 前部，
  // `index` 重定向就会落到真正的页面而不是子布局。
  const layoutEntries = [...layoutRoutes.values()].sort(
    (a, b) => getPathDepth(a.path) - getPathDepth(b.path),
  );
  layoutEntries.forEach((layoutRoute) => {
    const ancestor = findAncestorLayout(layoutRoute.path ?? "/", layoutRoutes);
    if (ancestor) {
      ensureChildren(ancestor.route).push({
        ...layoutRoute,
        path: toChildPath(layoutRoute.path as string, ancestor.base),
      });
    } else {
      routes.push(layoutRoute);
    }
  });

  layoutRoutes.forEach((layoutRoute) => {
    const children = layoutRoute.children ?? [];
    if (children.length === 0) return;
    // 已有真实 index 页（如 assets/index.tsx）时不要再塞导航占位。
    if (children.some((child) => child.index)) return;

    // 根布局若直接挂多个模块，不能按「第一个子路由」瞎跳（会跳到 collect 而不是素材）。
    if ((layoutRoute.path === "/" || layoutRoute.path === undefined) && defaultHomePage) {
      children.unshift({
        index: true,
        element: `navigate:${defaultHomePage}`,
      });
      return;
    }

    // 动态段/通配不能当默认页：`navigate:/x/:id` 会跳到一个字面量坏链接。
    const target = children.find(
      (child): child is AppRoute & { path: string } =>
        !child.splat &&
        typeof child.path === "string" &&
        child.path !== "" &&
        !child.path.includes(":") &&
        !child.path.includes("*"),
    );
    if (!target) return;
    const base = layoutRoute.path === "/" ? "" : (layoutRoute.path ?? "");
    children.unshift({
      index: true,
      element: `navigate:${`${base}/${target.path}`.replace(/\/+/g, "/")}`,
    });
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

function stripSkipLayoutMark(segment: string): {
  segment: string;
  skipLayouts: number;
} {
  const match = segment.match(NO_LAYOUT_MARK);
  if (!match) return { segment, skipLayouts: 0 };
  const digits = match[1] ?? "";
  const skipLayouts = digits === "" ? Number.POSITIVE_INFINITY : Number(digits);
  return {
    segment: segment.slice(0, -match[0].length),
    skipLayouts,
  };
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
  let skipLayouts = 0;

  for (let i = 0; i < rawSegments.length; i++) {
    let segment = rawSegments[i];
    if (!segment) continue;

    // `.@` / `.@N` 只作用在文件名（最后一段），目录段不认。
    if (!layout && i === rawSegments.length - 1) {
      const stripped = stripSkipLayoutMark(segment);
      segment = stripped.segment;
      skipLayouts = stripped.skipLayouts;
      if (!segment) return null;
    }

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

  // `foo/index.tsx` → path `/foo` + dirIndex；有同路径 layout 时挂成 index 子路由。
  let dirIndex = false;
  if (!layout && !splat && segments[segments.length - 1] === "index") {
    segments.pop();
    dirIndex = true;
  }

  return {
    path: segments.length === 0 ? "/" : `/${segments.join("/")}`,
    splat,
    skipLayouts,
    dirIndex: layout ? false : dirIndex,
  };
}

function routeFromParsed(
  parsed: ParsedRoute | null,
  componentImporter: PageLoader,
): PageRoute | null {
  if (!parsed) return null;

  if (parsed.path === "/404" && !parsed.splat) {
    return {
      path: "*",
      element: componentImporter,
      skipLayouts: parsed.skipLayouts,
    };
  }

  const route: PageRoute = {
    path: parsed.path,
    element: componentImporter,
    skipLayouts: parsed.skipLayouts,
  };
  if (parsed.splat) {
    route.splat = parsed.splat;
  }
  if (parsed.dirIndex) {
    route.dirIndex = true;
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
  const parsed = parseRoutePath(filePath, { layout: true });
  if (!parsed) return null;
  if (parsed.path === "/404" && !parsed.splat) {
    return {
      path: "*",
      element: componentImporter,
      children: [],
    };
  }
  return {
    path: parsed.path,
    element: componentImporter,
    children: [],
  };
}

/**
 * 根据文件路径创建路由配置
 */
function createRouteFromPath(
  filePath: string,
  componentImporter: PageLoader,
): PageRoute | null {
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

function ensureChildren(route: AppRoute): AppRoute[] {
  if (!route.children) {
    route.children = [];
  }
  return route.children;
}

/**
 * 找祖先布局（不包含自身）。
 * `skip`：在命中前再跳过几个 layout（按 layout 层，不是路径段）。
 * `Infinity` 表示全部跳过。`/library/collections/:id` 默认返回 `/library`。
 */
function findAncestorLayout(
  path: string,
  layouts: Map<string, AppRoute>,
  skip = 0,
): { route: AppRoute; base: string } | null {
  if (!path || path === "/" || path === "*") return null;

  let cursor = getParentPath(path);
  let skipped = 0;
  while (cursor) {
    const found = layouts.get(cursor);
    if (found) {
      if (skipped >= skip) return { route: found, base: cursor };
      skipped++;
    }
    if (cursor === "/") return null;
    cursor = getParentPath(cursor);
  }
  return null;
}

/** 嵌套路由的子路径不能带前导 `/`。 */
function toChildPath(path: string, base: string): string {
  const sliced = base === "/" ? path : path.slice(base.length);
  return sliced.replace(/^\/+/, "");
}
