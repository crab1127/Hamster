import { translate } from "@/i18n";
import { useEffect, useState, type ComponentType } from "react";
import { useLocation } from "react-router-dom";
import { LazyLoading } from "./lazy-loading";
import { useKeepAliveActive, useKeepAliveReport } from "./keepAlive";

export type PageMeta = {
  title?: string;
  /** 为 true 时，离开路由后由 KeepAliveOutlet 隐藏保留，不卸载。 */
  keepAlive?: boolean;
};

type PageModule = {
  default: ComponentType;
  meta?: PageMeta;
};

type PageRouteProps = {
  componentImporter: () => Promise<unknown>;
  path?: string;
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

/**
 * 懒加载一个页面模块并渲染，顺带写 `document.title`、登记 keepAlive。
 *
 * 应用默认无鉴权、只监听本机（docs/decisions.md #14），因此这里不做任何
 * 角色 / 权限 / 登录态判断；将来真要接入鉴权，在这一个组件里加即可。
 */
export default function PageRoute({
  componentImporter,
  path = "",
}: PageRouteProps) {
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
        if (!next.default) throw new Error(translate("页面没有默认导出"));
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
          error: translate("页面加载失败{{p0}}", { p0: message ? `：${message}` : "" }),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [componentImporter, path]);

  if (current.error) {
    return <div className="p-6 text-sm">{current.error}</div>;
  }

  if (!current.component) {
    return <LazyLoading message={translate("正在加载页面...")} />;
  }

  const Page = current.component;
  return <Page />;
}
