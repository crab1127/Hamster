import { Link, Outlet, useLocation } from "react-router-dom";
import { useTranslation } from "@hdm/i18n/react";
import {
  Bell,
  Copy,
  Cpu,
  Database,
  Download,
  Filter,
  FolderTree,
  Info,
  Palette,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Content } from "@/components/content";
import type { PageMeta } from "@/router/pageRoute";
import {
  resolveSettingsSection,
  settingsSectionPath,
  SETTINGS_ABOUT_SLUG,
  SETTINGS_ANALYSIS_SLUG,
  SETTINGS_APPEARANCE_SLUG,
  SETTINGS_COLLECT_SLUG,
  SETTINGS_DUPLICATES_SLUG,
  SETTINGS_GENERAL_SLUG,
  SETTINGS_IMPORT_SLUG,
  SETTINGS_LIBRARIES_SLUG,
  SETTINGS_MODELS_SLUG,
  SETTINGS_NOTIFICATIONS_SLUG,
  SETTINGS_SCAN_SLUG,
  SETTINGS_SEARCH_SLUG,
  SETTINGS_SECTIONS,
  SETTINGS_TOOLS_SLUG,
  SETTINGS_WATCH_SLUG,
} from "./_paths";

export const meta: PageMeta = {
  keepAlive: true,
};

/** 分组图标：与 _paths.ts 的分组一一对应，新增分组时在这里补一项。 */
const SECTION_ICONS: Record<string, LucideIcon> = {
  [SETTINGS_APPEARANCE_SLUG]: Palette,
  [SETTINGS_SEARCH_SLUG]: Search,
  [SETTINGS_COLLECT_SLUG]: Download,
  [SETTINGS_SCAN_SLUG]: ScanSearch,
  [SETTINGS_ANALYSIS_SLUG]: Cpu,
  [SETTINGS_LIBRARIES_SLUG]: Database,
  [SETTINGS_WATCH_SLUG]: FolderTree,
  [SETTINGS_NOTIFICATIONS_SLUG]: Bell,
  [SETTINGS_ABOUT_SLUG]: Info,
  [SETTINGS_GENERAL_SLUG]: SlidersHorizontal,
  [SETTINGS_MODELS_SLUG]: Cpu,
  [SETTINGS_TOOLS_SLUG]: Wrench,
  [SETTINGS_IMPORT_SLUG]: Filter,
  [SETTINGS_DUPLICATES_SLUG]: Copy,
};

/**
 * 设置模块布局：顶栏 + 两栏（左侧分组导航 | 右侧当前分组内容）。
 *
 * 每个分组是 `settings/<slug>.tsx` 子路由（`/settings/<slug>`），右栏由
 * `<Outlet />` 渲染；分组标题、说明与导航来自 _paths.ts（单一事实源）。
 */
export default function SettingsLayout() {
  const { t } = useTranslation("app");
  const { pathname } = useLocation();
  const active = resolveSettingsSection(pathname);

  return (
    <>
      <ModuleHeader title={t("settings.title")} />
      <Content className="flex min-h-0 flex-1">
        <nav
          aria-label={t("settings.navAria")}
          className="w-52 shrink-0 overflow-y-auto border-r border-border/70 bg-muted/20 px-2 py-3"
        >
          <p className="px-2 pb-2 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {t("settings.navGroup")}
          </p>
          <ul className="space-y-0.5">
            {SETTINGS_SECTIONS.map((item) => {
              const Icon = SECTION_ICONS[item.slug] ?? SlidersHorizontal;
              const selected = active === item.slug;
              return (
                <li key={item.slug}>
                  <Link
                    to={settingsSectionPath(item.slug)}
                    aria-current={selected ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition-colors",
                      selected
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground"
                    )}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">
                      {t(`settings.sections.${item.slug}.label`)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="min-h-0 min-w-0 flex-1">
          <Content className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="border-b border-border/70 px-5 py-4">
                <h2 className="text-[13px] font-semibold tracking-tight">
                  {t(`settings.sections.${active}.label`)}
                </h2>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t(`settings.sections.${active}.description`)}
                </p>
              </div>
              <Outlet />
            </div>
          </Content>
        </div>
      </Content>
    </>
  );
}
