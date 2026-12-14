import { useLocation } from "react-router-dom";
import { Content } from "@/components/content";
import { AboutSettings } from "./AboutSettings";
import { AnalysisSettings } from "./AnalysisSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { CollectSettings } from "./CollectSettings";
import { DuplicatesView } from "./DuplicatesView";
import { LibrariesSettings } from "./LibrariesSettings";
import { ModelsSettings } from "./ModelsSettings";
import { NotificationsSettings } from "./NotificationsSettings";
import { ScanFilterSettings } from "./ScanFilterSettings";
import { ScanSettings } from "./ScanSettings";
import { SearchSettings } from "./SearchSettings";
import { ToolsSettings } from "./ToolsSettings";
import { WatchRootsSettings } from "./WatchRootsSettings";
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
  SETTINGS_SCAN_HASH,
  SETTINGS_SEARCH_HASH,
  SETTINGS_SECTIONS,
  SETTINGS_TOOLS_HASH,
  SETTINGS_WATCH_HASH,
} from "@/pages/settings/_paths";

/** 通用分组：素材整理策略的说明位，具体偏好已拆到「外观」「采集默认」等分组。 */
function GeneralSettings() {
  return (
    <div className="space-y-5 px-5 py-5">
      <div className="rounded-xl border border-border/70 bg-card px-4 py-4 text-xs shadow-sm">
        <p className="font-medium text-foreground">素材与回收站</p>
        <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">
          删除素材会进入侧栏「回收站」，可还原或彻底清除（勾选后才删磁盘文件）。
          导入准入由「导入过滤规则」单独控制，未命中规则的图片、视频、音频、文档都会入库。
        </p>
      </div>
      <div className="rounded-xl border border-border/70 bg-card px-4 py-4 text-xs shadow-sm">
        <p className="font-medium text-foreground">关于偏好设置</p>
        <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">
          左侧分组中的偏好统一保存在应用设置里，跨库生效。主题也可从主界面底部的
          主题按钮切换，两处共用同一设置项。
        </p>
      </div>
    </div>
  );
}

/** 分组 hash → 内容组件。新增分组时在这里加一个分支。 */
function renderSection(hash: string) {
  switch (hash) {
    case SETTINGS_APPEARANCE_HASH:
      return <AppearanceSettings />;
    case SETTINGS_SEARCH_HASH:
      return <SearchSettings />;
    case SETTINGS_COLLECT_HASH:
      return <CollectSettings />;
    case SETTINGS_SCAN_HASH:
      return <ScanSettings />;
    case SETTINGS_ANALYSIS_HASH:
      return <AnalysisSettings />;
    case SETTINGS_LIBRARIES_HASH:
      return <LibrariesSettings />;
    case SETTINGS_WATCH_HASH:
      return <WatchRootsSettings />;
    case SETTINGS_NOTIFICATIONS_HASH:
      return <NotificationsSettings />;
    case SETTINGS_ABOUT_HASH:
      return <AboutSettings />;
    case SETTINGS_GENERAL_HASH:
      return <GeneralSettings />;
    case SETTINGS_MODELS_HASH:
      return <ModelsSettings />;
    case SETTINGS_TOOLS_HASH:
      return <ToolsSettings />;
    case SETTINGS_IMPORT_HASH:
      return <ScanFilterSettings />;
    case SETTINGS_DUPLICATES_HASH:
      return <DuplicatesView embedded />;
    default:
      return <GeneralSettings />;
  }
}

/**
 * 设置页内容：由布局提供左侧分组导航，这里按当前 hash 只渲染一个分组。
 * 分组标题与说明来自 _paths.ts 的单一事实源。
 */
export function SettingsView() {
  const location = useLocation();
  const active = resolveSettingsHash(location.hash);
  const section = SETTINGS_SECTIONS.find((item) => item.hash === active);

  return (
    <Content className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b border-border/70 px-5 py-4">
          <h2 className="text-[13px] font-semibold tracking-tight">
            {section?.label ?? "设置"}
          </h2>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {section?.description}
          </p>
        </div>
        {renderSection(active)}
      </div>
    </Content>
  );
}
