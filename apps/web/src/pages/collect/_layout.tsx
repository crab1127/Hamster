import { NavLink, Outlet } from "react-router-dom";
import { Download, ListVideo, Radio, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { translate } from "@/i18n";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Content } from "@/components/content";
import {
  COLLECT_PATH,
  COLLECT_SECTIONS,
  type CollectSectionId,
} from "./_paths";

const SECTION_ICONS: Record<CollectSectionId, LucideIcon> = {
  collect: Download,
  playlists: ListVideo,
  live: Radio,
};

/**
 * 采集模块布局：顶栏 + 左侧菜单 + 右侧当前菜单对应页面（`<Outlet />`）。
 *
 * 菜单项是真实路由（`/collect`、`/collect/playlists`、`/collect/live`），
 * 切换菜单即切换路由，右侧内容由对应页面渲染。
 */
export default function CollectLayout() {
  return (
    <>
      <ModuleHeader title={translate("采集器")} />
      <Content className="flex min-h-0 flex-1">
        <nav
          aria-label={translate("采集导航")}
          className="w-44 shrink-0 overflow-y-auto border-r border-border/70 bg-muted/20 px-2 py-3"
        >
          <p className="px-2 pb-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {translate("采集与监听")}
          </p>
          <ul className="space-y-0.5">
            {COLLECT_SECTIONS.map((item) => {
              const Icon = SECTION_ICONS[item.id];
              return (
                <li key={item.id}>
                  <NavLink
                    to={item.path}
                    end={item.path === COLLECT_PATH}
                    className={({ isActive }) =>
                      cn(
                        "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition-colors",
                        isActive
                          ? "bg-primary/10 font-medium text-primary"
                          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                      )
                    }
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{item.label}</span>
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <Outlet />
        </div>
      </Content>
    </>
  );
}
