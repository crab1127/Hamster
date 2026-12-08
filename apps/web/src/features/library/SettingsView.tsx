import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { DuplicatesView } from "./DuplicatesView";
import { ModelsSettings } from "./ModelsSettings";
import { ToolsSettings } from "./ToolsSettings";
import {
  LIBRARY_SETTINGS_DUPLICATES_HASH,
  LIBRARY_SETTINGS_MODELS_HASH,
  LIBRARY_SETTINGS_TOOLS_HASH,
} from "./paths";

/**
 * 设置页：素材说明、模型管理、外部工具、重复文件。
 */
export function SettingsView() {
  const location = useLocation();

  useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    if (
      hash !== LIBRARY_SETTINGS_DUPLICATES_HASH &&
      hash !== LIBRARY_SETTINGS_MODELS_HASH &&
      hash !== LIBRARY_SETTINGS_TOOLS_HASH
    ) {
      return;
    }
    const node = document.getElementById(hash);
    node?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [location.hash]);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-sm">
        <div className="min-w-0">
          <h1 className="text-[15px] font-semibold tracking-tight">设置</h1>
          <p className="text-[11px] text-muted-foreground">
            维护类能力集中在这里：模型、外部工具、重复文件等。
          </p>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-border/70 px-5 py-5">
          <h2 className="text-[13px] font-semibold tracking-tight">素材管理</h2>
          <p className="mt-1 text-[11px] text-muted-foreground">
            删除素材会进入侧栏「回收站」，可还原或彻底清除。导入路径、缓存策略等将在后续补齐。
          </p>
        </section>

        <section
          id={LIBRARY_SETTINGS_MODELS_HASH}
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
          id={LIBRARY_SETTINGS_TOOLS_HASH}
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

        <section id={LIBRARY_SETTINGS_DUPLICATES_HASH} className="scroll-mt-2">
          <div className="border-b border-border/70 px-5 py-4">
            <h2 className="text-[13px] font-semibold tracking-tight">重复文件</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              按完整哈希分组；默认只从库移除，勾选后才删磁盘文件。
            </p>
          </div>
          <DuplicatesView embedded />
        </section>
      </div>
    </main>
  );
}
