import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { DuplicatesView } from "./DuplicatesView";
import { ModelsSettings } from "./ModelsSettings";
import { ScanFilterSettings } from "./ScanFilterSettings";
import { ToolsSettings } from "./ToolsSettings";
import {
  SETTINGS_DUPLICATES_HASH,
  SETTINGS_IMPORT_HASH,
  SETTINGS_MODELS_HASH,
  SETTINGS_TOOLS_HASH,
} from "@/pages/settings/_paths";
import { Content } from "@/components/content";

/**
 * 设置页：素材说明、模型管理、外部工具、重复文件。
 */
export function SettingsView() {
  const location = useLocation();

  useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    if (
      hash !== SETTINGS_DUPLICATES_HASH &&
      hash !== SETTINGS_MODELS_HASH &&
      hash !== SETTINGS_TOOLS_HASH &&
      hash !== SETTINGS_IMPORT_HASH
    ) {
      return;
    }
    const node = document.getElementById(hash);
    node?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [location.hash]);

  return (
    <Content className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">

        <section className="border-b border-border/70 px-5 py-5">
          <h2 className="text-[13px] font-semibold tracking-tight">素材管理</h2>
          <p className="mt-1 text-[11px] text-muted-foreground">
            删除素材会进入侧栏「回收站」，可还原或彻底清除。导入路径、缓存策略等将在后续补齐。
          </p>
        </section>

        <section
          id={SETTINGS_MODELS_HASH}
          className="scroll-mt-2 border-b border-border"
        >
          <div className="border-b border-border/70 px-5 py-4">
            <h2 className="text-[13px] font-semibold tracking-tight">模型管理</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              安装与启用本地模型；下载源可选国内镜像或官方。
            </p>
          </div>
          <ModelsSettings />
        </section>

        <section
          id={SETTINGS_TOOLS_HASH}
          className="scroll-mt-2 border-b border-border"
        >
          <div className="border-b border-border/70 px-5 py-4">
            <h2 className="text-[13px] font-semibold tracking-tight">外部工具</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              ffmpeg 与 yt-dlp 不进安装包，用到时按需下载、可原地更新。
            </p>
          </div>
          <ToolsSettings />
        </section>

        <section id={SETTINGS_IMPORT_HASH} className="scroll-mt-2 border-b border-border">
          <div className="border-b border-border/70 px-5 py-4">
            <h2 className="text-[13px] font-semibold tracking-tight">导入过滤规则</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              唯一的导入准入控制：没被这里排除的文件都会入库，命中的目录整棵跳过。
            </p>
          </div>
          <ScanFilterSettings />
        </section>

        <section id={SETTINGS_DUPLICATES_HASH} className="scroll-mt-2">
          <div className="border-b border-border/70 px-5 py-4">
            <h2 className="text-[13px] font-semibold tracking-tight">重复文件</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              按完整哈希分组；默认只从库移除，勾选后才删磁盘文件。
            </p>
          </div>
          <DuplicatesView embedded />
        </section>
      </div>
    </Content>
  );
}
