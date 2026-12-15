import { translate } from "@/i18n";
/** 通用分组：素材整理策略的说明位，具体偏好已拆到「外观」「采集默认」等分组。 */
export default function GeneralSettings() {
  return (
    <div className="space-y-5 px-5 py-5">
      <div className="rounded-xl border border-border/70 bg-card px-4 py-4 text-xs shadow-sm">
        <p className="font-medium text-foreground">{translate("素材与回收站")}</p>
        <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">
          {" "}{translate("删除素材会进入侧栏「回收站」，可还原或彻底清除（勾选后才删磁盘文件）。 导入准入由「导入过滤规则」单独控制，未命中规则的图片、视频、音频、文档都会入库。")}{" "}</p>
      </div>
      <div className="rounded-xl border border-border/70 bg-card px-4 py-4 text-xs shadow-sm">
        <p className="font-medium text-foreground">{translate("关于偏好设置")}</p>
        <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">
          {" "}{translate("左侧分组中的偏好统一保存在应用设置里，跨库生效。主题也可从主界面底部的 主题按钮切换，两处共用同一设置项。")}{" "}</p>
      </div>
    </div>
  );
}
