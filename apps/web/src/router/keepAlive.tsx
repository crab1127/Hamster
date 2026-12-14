import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  UNSAFE_LocationContext,
  UNSAFE_RouteContext,
  useLocation,
  useOutlet,
} from "react-router-dom";

type KeepAliveContextValue = {
  /** 叶子页在 meta.keepAlive 时登记/撤销（按 reporter id）。 */
  report: (reporterId: string, enabled: boolean) => void;
  /** 当前前台路由树是否有页面要求 keepAlive。 */
  activeRequested: boolean;
  /** 某 cacheKey 是否应在离开后保留。 */
  shouldKeep: (cacheKey: string) => boolean;
  /** 将当前 cacheKey 记入保留名单。 */
  include: (cacheKey: string) => void;
  /** 当前分支是否处于前台（供页面暂停定时器等）。 */
  isActive: boolean;
};

const KeepAliveContext = createContext<KeepAliveContextValue | null>(null);

const OutletDepthContext = createContext(0);

/** 根 Provider：包在 Router 内即可。 */
export function KeepAliveProvider({ children }: { children: ReactNode }) {
  const [reporters, setReporters] = useState(() => new Map<string, boolean>());
  const keptRef = useRef(new Set<string>());
  const [, bump] = useState(0);

  const activeRequested = useMemo(
    () => [...reporters.values()].some(Boolean),
    [reporters],
  );

  const value = useMemo<KeepAliveContextValue>(
    () => ({
      report: (reporterId, enabled) => {
        setReporters((prev) => {
          const current = prev.get(reporterId);
          if (enabled) {
            if (current === true) return prev;
            const next = new Map(prev);
            next.set(reporterId, true);
            return next;
          }
          if (current === undefined) return prev;
          const next = new Map(prev);
          next.delete(reporterId);
          return next;
        });
      },
      activeRequested,
      shouldKeep: (cacheKey) => keptRef.current.has(cacheKey),
      include: (cacheKey) => {
        if (keptRef.current.has(cacheKey)) return;
        keptRef.current.add(cacheKey);
        bump((n) => n + 1);
      },
      isActive: true,
    }),
    [activeRequested],
  );

  return (
    <KeepAliveContext.Provider value={value}>{children}</KeepAliveContext.Provider>
  );
}

function useKeepAliveContext() {
  const ctx = useContext(KeepAliveContext);
  if (!ctx) {
    throw new Error("KeepAliveProvider is required for keepAlive routes");
  }
  return ctx;
}

/**
 * 页面 / PageRoute 调用：meta.keepAlive 为 true 时登记。
 * reporterId 建议用组件内稳定 id（如 path）。
 */
export function useKeepAliveReport(reporterId: string, enabled: boolean) {
  const ctx = useContext(KeepAliveContext);
  useLayoutEffect(() => {
    if (!ctx) return;
    ctx.report(reporterId, enabled);
    return () => ctx.report(reporterId, false);
  }, [ctx, reporterId, enabled]);
}

/** 缓存页是否在前台。未包在 KeepAlive 内时视为 true。 */
export function useKeepAliveActive() {
  const ctx = useContext(KeepAliveContext);
  return ctx?.isActive ?? true;
}

type KeepAliveOutletProps = {
  /** 同时保留的最大分支数（含当前）。超出按 LRU 丢弃。 */
  max?: number;
  /**
   * 只保留匹配的 cacheKey；不匹配的分支离开即卸载（照常销毁）。
   *
   * 叶子层用它把「文件夹 / 画布下钻」排除在缓存外：那两类是不同数据集，
   * 各自带独立选中态与滚动位置，留着只会白占内存。
   */
  match?: (cacheKey: string) => boolean;
};

/**
 * 根层只保留**当前库**的分支（迭代 43 / D-094）。
 *
 * 从 `/library/a/assets` 切到 `/library/b/assets` 不是"切走一个模块"，是换了一份
 * 数据：库 A 的 DOM 留在后台只会拿着新前缀继续轮询，选中态也会被带过去。
 * 切到 `/browser`、`/settings` 时 `liveLibraryKey` 为 null，库分支照常保留。
 */
function isForeignLibraryBranch(
  depth: number,
  key: string,
  liveLibraryKey: string | null,
): boolean {
  return (
    depth === 0 &&
    liveLibraryKey !== null &&
    key.startsWith("/library/") &&
    key !== liveLibraryKey
  );
}

/**
 * 声明式 Router（Browser/Hash）没有 useMatches，用 pathname 推 cacheKey：
 * - 根 Outlet（depth 0）：`/library/:id` 按**库**取（切库即重建整棵树）、
 *   其余取首段（`/browser`、`/settings`，模块级，子路由不拆份）
 * - 库内嵌套 Outlet（depth ≥ 1）：按**模块**取（`/library/:id/assets`），
 *   不按叶子页拆份——否则 `/assets`、`/assets/tags`、`/assets/boards/:id`
 *   会各留一份布局（含副作用），既浪费又曾复制多条 SSE 长连接
 *
 * 根 Outlet 不能按 `/library` 取 key：那样所有库共用一个分支，切库后
 * 旧库的 DOM 与滚动位置会被当成新库继续复用。
 */
function useOutletCacheKey(depth: number): string {
  const { pathname } = useLocation();
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return "/";
  if (depth === 0) {
    if (segments[0] === "library" && segments[1]) return `/library/${segments[1]}`;
    return `/${segments[0]}`;
  }
  // `/library/:libraryId/:module/...` → `/library/:libraryId/:module`
  if (segments[0] === "library" && segments[1] && segments[2]) {
    const base = `/library/${segments[1]}/${segments[2]}`;
    // 模块层：按模块取，子路由不拆份。
    if (depth === 1) return base;
    // 叶子层（模块内的菜单页）：按一级叶子段归一，让「全部 / 标签 / 回收站 /
    // 未分类」各留一份 DOM —— 切菜单不再卸载重建，滚动位置与已解码缩略图都保住。
    // folders / boards 下钻是不同数据集、各带独立选中态，共享会串，故不归一
    // （由上层 KeepAliveOutlet 的 match 排除，不进保留名单）。
    const leaf = segments[3];
    if (!leaf) return base;
    if (leaf === "folders" || leaf === "boards") return pathname;
    return `${base}/${leaf}`;
  }
  return pathname.startsWith("/") ? pathname : `/${pathname}`;
}

/**
 * 替换 `<Outlet />`：对 meta.keepAlive 的分支离开后隐藏保留，其余照常卸载。
 *
 * 隐藏分支会冻结 Location/Route context，避免后台页读到前台 URL。
 */
export function KeepAliveOutlet({ max = 8, match }: KeepAliveOutletProps) {
  const parent = useKeepAliveContext();
  const outlet = useOutlet();
  const depth = useContext(OutletDepthContext);
  const cacheKey = useOutletCacheKey(depth);

  const [keys, setKeys] = useState<string[]>(() => (cacheKey ? [cacheKey] : []));
  const orderRef = useRef<string[]>(cacheKey ? [cacheKey] : []);
  const prevKeyRef = useRef(cacheKey);

  /**
   * 根层只保留**当前库**的分支（迭代 43 / D-094）。
   *
   * 从 `/library/a/assets` 切到 `/library/b/assets` 不是"切走一个模块"，是换了一份
   * 数据：库 A 的 DOM 留在后台只会拿着新前缀继续轮询，还会把选中态带过去。
   * 切到 `/browser`、`/settings` 时 `liveLibraryKey` 为 null，库分支照常保留。
   */
  const { pathname } = useLocation();
  const liveLibraryKey = (() => {
    const segments = pathname.split("/").filter(Boolean);
    return segments[0] === "library" && segments[1] ? `/library/${segments[1]}` : null;
  })();

  // 当前 key 是否允许进保留名单；不匹配的（如文件夹/画布下钻）离开即销毁。
  const keepable = !match || match(cacheKey);

  useLayoutEffect(() => {
    if (parent.activeRequested && keepable) {
      parent.include(cacheKey);
    }
  }, [parent, cacheKey, parent.activeRequested, keepable]);

  useLayoutEffect(() => {
    const prevKey = prevKeyRef.current;
    prevKeyRef.current = cacheKey;

    const order = orderRef.current;
    touchOrder(order, cacheKey);

    setKeys((current) => {
      let next = current.includes(cacheKey) ? [...current] : [...current, cacheKey];

      if (
        prevKey !== cacheKey &&
        (!parent.shouldKeep(prevKey) ||
          isForeignLibraryBranch(depth, prevKey, liveLibraryKey))
      ) {
        next = next.filter((key) => key !== prevKey);
        const idx = order.indexOf(prevKey);
        if (idx >= 0) order.splice(idx, 1);
      }

      next = next.filter(
        (key) =>
          key === cacheKey ||
          (parent.shouldKeep(key) &&
            !isForeignLibraryBranch(depth, key, liveLibraryKey)),
      );

      while (next.length > max) {
        const victim =
          order.find((key) => key !== cacheKey && next.includes(key)) ??
          next.find((key) => key !== cacheKey);
        if (!victim) break;
        next = next.filter((key) => key !== victim);
        const idx = order.indexOf(victim);
        if (idx >= 0) order.splice(idx, 1);
      }

      if (sameKeys(current, next)) return current;
      return next;
    });
  }, [cacheKey, max, parent, depth, liveLibraryKey]);

  return (
    <OutletDepthContext.Provider value={depth + 1}>
      {keys.map((key) => (
        <KeepAliveBranch
          key={key}
          active={key === cacheKey}
          outlet={key === cacheKey ? outlet : null}
          parent={parent}
        />
      ))}
    </OutletDepthContext.Provider>
  );
}

function KeepAliveBranch({
  active,
  outlet,
  parent,
}: {
  active: boolean;
  outlet: ReactNode;
  parent: KeepAliveContextValue;
}) {
  const savedOutlet = useRef(outlet);
  if (outlet) {
    savedOutlet.current = outlet;
  }

  const routeCtx = useContext(UNSAFE_RouteContext);
  const locationCtx = useContext(UNSAFE_LocationContext);
  const savedRoute = useRef(routeCtx);
  const savedLocation = useRef(locationCtx);
  if (active) {
    savedRoute.current = routeCtx;
    savedLocation.current = locationCtx;
  }

  const value = useMemo<KeepAliveContextValue>(
    () => ({ ...parent, isActive: active }),
    [parent, active],
  );

  if (!savedOutlet.current) return null;

  return (
    <KeepAliveContext.Provider value={value}>
      <UNSAFE_LocationContext.Provider
        value={active ? locationCtx : savedLocation.current}
      >
        <UNSAFE_RouteContext.Provider value={active ? routeCtx : savedRoute.current}>
          <div
            className={
              active
                ? "flex h-full min-h-0 min-w-0 flex-1 flex-col"
                : "pointer-events-none invisible absolute inset-0 -z-10"
            }
            aria-hidden={!active}
          >
            {savedOutlet.current}
          </div>
        </UNSAFE_RouteContext.Provider>
      </UNSAFE_LocationContext.Provider>
    </KeepAliveContext.Provider>
  );
}

function touchOrder(order: string[], key: string) {
  const idx = order.indexOf(key);
  if (idx >= 0) order.splice(idx, 1);
  order.push(key);
}

function sameKeys(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  return a.every((key, index) => key === b[index]);
}
