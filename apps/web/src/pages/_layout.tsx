import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Compass, Globe2, Layers, ListTodo, Settings } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { systemApi } from "@/api/assets";
import { ThemeToggle } from "@/theme/ThemeProvider";
import { ASSETS_PATH } from "@/pages/assets/_paths";
import { BROWSER_PATH } from "@/pages/browser/_paths";
import { BrowserView } from "@/pages/browser/_/BrowserView";
import { COLLECT_PATH } from "@/pages/collect/_paths";
import { SETTINGS_PATH } from "@/pages/settings/_paths";
import { TASK_PATH } from "@/pages/task/_paths";
import { useTaskBadge } from "@/pages/task/_/useTasks";

type ModuleId = "assets" | "collect" | "tasks" | "browser" | "settings";

const MODULES: Array<{
  id: Exclude<ModuleId, "settings">;
  to: string;
  label: string;
  icon: typeof Layers;
}> = [
  { id: "assets", to: ASSETS_PATH, label: "素材", icon: Layers },
  { id: "collect", to: COLLECT_PATH, label: "采集器", icon: Globe2 },
  { id: "tasks", to: TASK_PATH, label: "任务中心", icon: ListTodo },
  { id: "browser", to: BROWSER_PATH, label: "浏览器", icon: Compass },
];

function pathMatches(pathname: string, base: string) {
  return pathname === base || pathname.startsWith(`${base}/`);
}

function resolveModule(pathname: string): ModuleId {
  if (pathMatches(pathname, COLLECT_PATH)) return "collect";
  if (pathMatches(pathname, TASK_PATH)) return "tasks";
  if (pathMatches(pathname, BROWSER_PATH)) return "browser";
  if (pathMatches(pathname, SETTINGS_PATH)) return "settings";
  return "assets";
}

function railButtonClass(active: boolean) {
  return (
    "relative flex size-10 items-center justify-center rounded-xl transition-colors duration-150 " +
    (active
      ? "bg-primary/12 text-primary"
      : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground")
  );
}

function ModuleRail() {
  const location = useLocation();
  const current = resolveModule(location.pathname);
  const badge = useTaskBadge();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: systemApi.health,
    staleTime: 30_000,
    retry: false,
  });

  const badgeValue = badge.failed > 0 ? badge.failed : badge.active;

  return (
    <aside
      className="flex w-14 shrink-0 flex-col items-center border-r border-sidebar-border bg-sidebar py-2.5"
      aria-label="应用模块"
    >
      <nav className="flex flex-1 flex-col items-center gap-1">
        {MODULES.map((item) => {
          const Icon = item.icon;
          const active = current === item.id;
          return (
            <NavLink
              key={item.id}
              to={item.to}
              title={item.label}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={railButtonClass(active)}
            >
              <Icon className="size-[18px]" aria-hidden />
              {item.id === "tasks" && badgeValue > 0 && (
                <span
                  className={
                    "absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold tabular-nums " +
                    (badge.failed > 0
                      ? "bg-destructive text-destructive-foreground"
                      : "bg-primary text-primary-foreground")
                  }
                >
                  {badgeValue > 99 ? "99+" : badgeValue}
                </span>
              )}
              {active && <span className="sr-only">（当前）</span>}
            </NavLink>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col items-center gap-1">
        <NavLink
          to={SETTINGS_PATH}
          title="设置"
          aria-label="设置"
          className={railButtonClass(current === "settings")}
        >
          <Settings className="size-[18px]" aria-hidden />
          {current === "settings" && <span className="sr-only">（当前）</span>}
        </NavLink>
        <ThemeToggle compact />
        <div
          className="flex size-10 items-center justify-center"
          title={
            health.isError
              ? "服务端未连接"
              : health.data
                ? `服务端 v${health.data.version}`
                : "连接服务端…"
          }
        >
          <span
            className={
              "size-1.5 rounded-full " +
              (health.isError
                ? "bg-destructive"
                : health.data
                  ? "bg-emerald-500 shadow-[0_0_0_3px] shadow-emerald-500/15"
                  : "bg-muted-foreground/40")
            }
            aria-hidden
          />
          <span className="sr-only">
            {health.isError
              ? "服务端未连接"
              : health.data
                ? `服务端 v${health.data.version}`
                : "连接服务端"}
          </span>
        </div>
      </div>
    </aside>
  );
}

/**
 * 根布局：全局模块轨 + 子模块 Outlet。
 * 浏览器模块 KeepAlive：切走只隐藏，原生 WebView 不销毁、不重载。
 */
export default function RootLayout() {
  const location = useLocation();
  const isBrowser = resolveModule(location.pathname) === "browser";
  const [browserMounted, setBrowserMounted] = useState(isBrowser);

  useEffect(() => {
    if (isBrowser) setBrowserMounted(true);
  }, [isBrowser]);

  return (
    <div className="flex h-full overflow-hidden bg-background text-foreground">
      <ModuleRail />
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* 非浏览器：正常 Outlet；浏览器时不挂 Outlet，避免双份页面 */}
        {!isBrowser ? <Outlet /> : null}

        {browserMounted ? (
          <div
            className={
              isBrowser
                ? "flex h-full min-h-0 flex-1 flex-col overflow-hidden"
                : "pointer-events-none invisible absolute inset-0 -z-10 overflow-hidden"
            }
            aria-hidden={!isBrowser}
          >
            <BrowserView moduleActive={isBrowser} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
