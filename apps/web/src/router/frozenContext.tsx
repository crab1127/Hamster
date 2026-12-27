import { useContext, useState, type ReactNode } from "react";
import { UNSAFE_LocationContext, UNSAFE_RouteContext } from "react-router-dom";

/**
 * keepAlive 后台分支的「冻结路由上下文」适配层。
 *
 * 隐藏页必须保留离开时的 location / route context，否则子页的 useLocation / useParams
 * 会读到前台 URL。react-router v7 没有公开对应 API，因此把 UNSAFE_* 的使用收口在这一个文件：
 * 其余路由代码不接触内部实现，将来迁移路由器或官方 keepAlive 方案时只需替换本文件。
 */
export function FrozenRouterProvider({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const routeCtx = useContext(UNSAFE_RouteContext);
  const locationCtx = useContext(UNSAFE_LocationContext);
  const [frozen, setFrozen] = useState(() => ({ routeCtx, locationCtx }));

  // 前台时同步快照；后台时保留最后一次激活的 context（React 官方的渲染期状态调整模式）。
  if (
    active &&
    (frozen.routeCtx !== routeCtx || frozen.locationCtx !== locationCtx)
  ) {
    setFrozen({ routeCtx, locationCtx });
  }

  return (
    <UNSAFE_LocationContext.Provider
      value={active ? locationCtx : frozen.locationCtx}
    >
      <UNSAFE_RouteContext.Provider
        value={active ? routeCtx : frozen.routeCtx}
      >
        {children}
      </UNSAFE_RouteContext.Provider>
    </UNSAFE_LocationContext.Provider>
  );
}
