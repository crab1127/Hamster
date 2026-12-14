import { Link, Outlet, useLocation } from "react-router-dom";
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
import type { PageMeta } from "@/router/pageRoute";
import {
  resolveSettingsHash,
  SETTINGS_ABOUT_HASH,
  SETTINGS_ANALYSIS_HASH,
  SETTINGS_APPEARANCE_HASH,
  SETTINGS_COLLECT_HASH,
  SETTINGS_DUPLICATES_HASH,
  SETTINGS_GENERAL_HASH,
  SETTINGS_IMPORT_HASH,
  SETTINGS_LIBRARIES_HASH,
  SETTINGS_MODELS_HASH,
  SETTINGS_NOTIFICATIONS_HASH,
  SETTINGS_PATH,
  SETTINGS_SCAN_HASH,
  SETTINGS_SEARCH_HASH,
  SETTINGS_SECTIONS,
  SETTINGS_TOOLS_HASH,
  SETTINGS_WATCH_HASH,
} from "./_paths";

export const meta: PageMeta = {
  keepAlive: true,
};

/** 分组图标：与 _paths.ts 的分组一一对应，新增分组时在这里补一项。 */
const SECTION_ICONS: Record<string, LucideIcon> = {
  [SETTINGS_APPEARANCE_HASH]: Palette,
  [SETTINGS_SEARCH_HASH]: Search,
  [SETTINGS_COLLECT_HASH]: Download,
  [SETTINGS_SCAN_HASH]: ScanSearch,
  [SETTINGS_ANALYSIS_HASH]: Cpu,
  [SETTINGS_LIBRARIES_HASH]: Database,
  [SETTINGS_WATCH_HASH]: FolderTree,
  [SETTINGS_NOTIFICATIONS_HASH]: Bell,
  [SETTINGS_ABOUT_HASH]: Info,
  [SETTINGS_GENERAL_HASH]: SlidersHorizontal,
  [SETTINGS_MODELS_HASH]: Cpu,
  [SETTINGS_TOOLS_HASH]: Wrench,
  [SETTINGS_IMPORT_HASH]: Filter,
  [SETTINGS_DUPLICATES_HASH]: Copy,
};

/**
 * 设置模块布局：顶栏 + 两栏（左侧分组导航 | 右侧当前分组内容）。
 *
 * 导航用 hash 切换，右栏由 SettingsView 按当前 hash 只渲染一个分组——
 * 避免把所有设置堆在一张长页里互相挤压。分组元数据来自 _paths.ts（单一事实源）。
 */
export default function SettingsLayout() {
  const { hash } = useLocation();
  const active = resolveSettingsHash(hash);

  return (
    <>
      <ModuleHeader title="设置" />
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="设置分组"
          className="w-52 shrink-0 overflow-y-auto border-r border-border/70 bg-muted/20 px-2 py-3"
        >
          <p className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            偏好设置
          </p>
          <ul className="space-y-0.5">
            {SETTINGS_SECTIONS.map((section) => {
              const Icon = SECTION_ICONS[section.hash] ?? SlidersHorizontal;
              const selected = active === section.hash;
              return (
                <li key={section.hash}>
                  <Link
                    to={`${SETTINGS_PATH}#${section.hash}`}
                    aria-current={selected ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition-colors",
                      selected
                        ? "bg-primary/10 font-medium text-primary"
                        : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                    )}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{section.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="min-h-0 min-w-0 flex-1">
          <Outlet />
        </div>
      </div>
    </>
  );
}
