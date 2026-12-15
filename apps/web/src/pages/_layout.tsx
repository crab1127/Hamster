import { translate } from "@/i18n";
import { NavLink, useLocation } from "react-router-dom"
import { Compass, Database, Globe2, ListTodo, Settings } from "lucide-react"
import { useTranslation } from "@hdm/i18n/react"
import { useQuery } from "@tanstack/react-query"
import { systemApi } from "@/api/assets"
import { useLibraries, useResolvedLibraryId } from "@/api/useCurrentLibrary"
import { ThemeToggle } from "@/theme/ThemeProvider"
import { KeepAliveOutlet } from "@/router/keepAlive"
import { BrandLogo, NotificationBell, WindowControls } from "@/components"
import { libraryIdFromPath } from "@/store/libraryStore"
import { useLiveEvents } from "@/live/useLiveEvents"
import { useTaskBadge } from "./tasks/_/useTasks"

function pathMatches(pathname: string, base: string) {
  return pathname === base || pathname.startsWith(`${base}/`)
}

function railButtonClass(active: boolean) {
  return (
    "relative flex size-10 items-center justify-center rounded-xl transition-colors duration-150 " +
    (active
      ? "bg-primary/12 text-primary"
      : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground")
  )
}

/**
 * 库的短标签：侧栏只有 56px，放不下全名。
 *
 * 中文取前 3 个字（`素材1` / `素材2` 才区分得开），纯 ASCII 取前 4 个字符大写
 * （`lib1` → `LIB1`）。全名走 title，悬停可见。
 */
function libraryBadge(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) {
    return translate("库")
  }
  if (/^[\x20-\x7e]+$/.test(trimmed)) {
    return trimmed.slice(0, 4).toUpperCase()
  }
  return trimmed.slice(0, 3)
}

/**
 * 侧栏：上半每个资源库一个素材入口；下半是主库管的通用模块（采集 / 任务 / 浏览器）。
 */
function ModuleRail() {
  const { t } = useTranslation("app")
  const { t: tc } = useTranslation()
  const location = useLocation()
  const librariesQuery = useLibraries()
  const libraries = librariesQuery.data?.libraries ?? []
  const activeId = useResolvedLibraryId()
  const urlLibraryId = libraryIdFromPath(location.pathname)
  // 任务队列在主库，无库也能查；角标不依赖当前打开的资源库。
  const badge = useTaskBadge(true)

  const health = useQuery({
    queryKey: ["health"],
    queryFn: systemApi.health,
    staleTime: 30_000,
    retry: false,
  })

  const badgeValue = badge.failed > 0 ? badge.failed : badge.active
  // 采集写入需要至少一个库当落点；任务中心只读主库，始终可进。
  const hasLibrary = activeId !== null || libraries.length > 0

  return (
    <aside
      className="flex w-14 shrink-0 flex-col items-center pb-2.5"
      aria-label={t("rail.modulesAria")}
    >
      {/* 软件标识：始终是回到当前资源库的入口，没有库时由 `/library` 转去引导页。 */}
      <div
        title="HDM Assets"
        aria-label="HDM Assets"
        data-tauri-drag-region="deep"
        className="flex size-10 shrink-0 items-center justify-center transition-transform hover:scale-105 active:scale-95"
      >
        <BrandLogo className="size-8" />
      </div>
      <nav
        className="flex max-h-[46%] shrink-0 flex-col items-center gap-1 overflow-y-auto px-1"
        aria-label={t("rail.librariesAria")}
      >
        {libraries.map((library) => {
          const to = `/library/${encodeURIComponent(library.id)}/assets`
          // 只在素材模块下高亮：切到采集/任务时高亮应该落在那个模块上。
          const active =
            urlLibraryId === library.id && pathMatches(location.pathname, to)
          return (
            <NavLink
              key={library.id}
              to={to}
              title={`${library.name}\n${library.root}`}
              aria-label={t("rail.libraryAria", { name: library.name })}
              aria-current={active ? "page" : undefined}
              className={
                "relative flex size-10 items-center justify-center rounded-xl transition-colors duration-150 " +
                (active
                  ? "bg-primary/12 text-primary"
                  : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground")
              }
            >
              {libraryBadge(library.name)}
            </NavLink>
          )
        })}
        {librariesQuery.isPending && (
          <span
            className="size-9 animate-pulse rounded-lg bg-muted/60"
            aria-hidden
          />
        )}
      </nav>

      <nav
        className="flex flex-1 flex-col items-center gap-1"
        aria-label={t("rail.commonAria")}
      >
        <RailLink
          to="/collect"
          label={t("rail.collect")}
          icon={Globe2}
          active={pathMatches(location.pathname, "/collect")}
          disabled={!hasLibrary}
        />
        <RailLink
          to="/tasks"
          label={t("rail.tasks")}
          icon={ListTodo}
          active={pathMatches(location.pathname, "/tasks")}
          badge={
            badgeValue > 0
              ? badgeValue > 99
                ? "99+"
                : String(badgeValue)
              : undefined
          }
          badgeTone={badge.failed > 0 ? "danger" : "primary"}
        />
        <RailLink
          to="/browser"
          label={t("rail.browser")}
          icon={Compass}
          active={pathMatches(location.pathname, "/browser")}
        />
      </nav>

      <div className="mt-auto flex flex-col items-center gap-1">
        <RailLink
          to="/settings"
          label={t("rail.settings")}
          icon={Settings}
          active={pathMatches(location.pathname, "/settings")}
        />
        <NotificationBell />
        <ThemeToggle compact />
        <div
          className="flex size-10 items-center justify-center"
          title={
            health.isError
              ? tc("server.disconnected")
              : health.data
                ? tc("server.version", { version: health.data.version })
                : tc("server.connecting")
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
              ? tc("server.disconnected")
              : health.data
                ? tc("server.version", { version: health.data.version })
                : tc("server.connecting")}
          </span>
        </div>
      </div>
    </aside>
  )
}

function RailLink({
  to,
  label,
  icon: Icon,
  active,
  badge,
  badgeTone = "primary",
  disabled,
}: {
  to: string
  label: string
  icon: typeof Database
  active: boolean
  badge?: string
  badgeTone?: "primary" | "danger"
  /** 没有资源库时禁用采集（下载需要落点库）。 */
  disabled?: boolean
}) {
  const { t } = useTranslation("app")
  if (disabled) {
    return (
      <span
        aria-disabled
        title={t("rail.disabledHint", { label })}
        className="relative flex size-10 cursor-not-allowed items-center justify-center rounded-xl text-muted-foreground/40"
      >
        <Icon className="size-[18px]" aria-hidden />
      </span>
    )
  }

  return (
    <NavLink
      to={to}
      title={label}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className={railButtonClass(active)}
    >
      <Icon className="size-[18px]" aria-hidden />
      {badge && (
        <span
          className={
            "absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold tabular-nums " +
            (badgeTone === "danger"
              ? "text-destructive-foreground bg-destructive"
              : "bg-primary text-primary-foreground")
          }
        >
          {badge}
        </span>
      )}
      {active && <span className="sr-only">{t("rail.current")}</span>}
    </NavLink>
  )
}

/**
 * 根布局：库入口 + 通用模块轨 + KeepAliveOutlet。
 *
 * `KeepAliveOutlet` 的 key 带上当前库：换库时整棵模块树重建，
 * 不会把上一个库的滚动位置 / 选中态带过来（缓存本身已按库隔离）。
 */
export default function RootLayout() {
  const { pathname } = useLocation()
  const libraryId = libraryIdFromPath(pathname)
  // 根布局挂一次：分析完成刷列表 + 新通知刷角标。
  useLiveEvents()

  return (
    <div className="flex h-full overflow-hidden bg-background text-foreground">
      <ModuleRail />
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="absolute top-0 right-0 z-20 flex items-center">
          <WindowControls />
        </div>
        <KeepAliveOutlet key={libraryId ?? "root"} />
      </div>
    </div>
  )
}
