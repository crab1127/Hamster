import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useKeepAliveActive } from "@/router/keepAlive";
import { useAssetsSearchStore } from "./assetsSearchStore";
import { readUrlState, urlStateToParams } from "./filters";

/** 路由自有参数：不属于筛选/排序/视图，写回 URL 时原样保留。 */
const ROUTE_PARAMS = ["sub", "deep"] as const;

/** 忽略参数顺序比较两组 query，避免无意义的重复跳转。 */
function sameParams(a: URLSearchParams, b: URLSearchParams): boolean {
  const normalize = (params: URLSearchParams) =>
    [...params.entries()]
      .sort(([ak, av], [bk, bv]) =>
        ak === bk ? av.localeCompare(bv) : ak.localeCompare(bk),
      )
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
  return normalize(a) === normalize(b);
}

/**
 * 素材模块唯一的 URL ↔ store 同步器，挂在模块布局上（每个库仅一个实例）。
 *
 * - 外部导航（深链、前进/后退、顶栏跳页）→ 用 URL 回填 store；
 * - store 变化（顶栏搜索、排序、视图切换）→ 投影回 URL，保留 sub/deep；
 * - `lastWritten` 区分「自己写回」与「外部导航」，避免二次跳转与死循环；
 * - keepAlive 后台分支冻结了 location，一律跳过同步。
 */
export function useAssetsUrlSync(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const active = useKeepAliveActive();
  const filter = useAssetsSearchStore((s) => s.filter);
  const sort = useAssetsSearchStore((s) => s.sort);
  const order = useAssetsSearchStore((s) => s.order);
  const view = useAssetsSearchStore((s) => s.view);
  const replaceFromUrl = useAssetsSearchStore((s) => s.replaceFromUrl);
  const toUrlState = useAssetsSearchStore((s) => s.toUrlState);
  /** 最近一次由本同步器写出的 search，用于识别「自己的写回」。 */
  const lastWritten = useRef<string | null>(null);

  useEffect(() => {
    if (!active) return;
    const current = location.search.replace(/^\?/, "");
    const incoming = new URLSearchParams(current);

    if (current !== lastWritten.current) {
      // 外部导航：以 URL 为准回填 store；规范化写回由下一轮 store 变化完成。
      lastWritten.current = current;
      replaceFromUrl(readUrlState(current));
      return;
    }

    const next = new URLSearchParams();
    for (const key of ROUTE_PARAMS) {
      for (const value of incoming.getAll(key)) next.append(key, value);
    }
    for (const [key, value] of urlStateToParams(toUrlState())) {
      next.append(key, value);
    }

    if (sameParams(next, incoming)) return;
    const search = next.toString();
    lastWritten.current = search;
    void navigate(
      { pathname: location.pathname, search: search ? `?${search}` : "" },
      { replace: true },
    );
  }, [
    active,
    filter,
    location.pathname,
    location.search,
    navigate,
    order,
    replaceFromUrl,
    sort,
    toUrlState,
    view,
  ]);
}
