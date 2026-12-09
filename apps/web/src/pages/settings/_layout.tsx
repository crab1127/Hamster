import { Outlet } from "react-router-dom";
import { ModuleHeader } from "@/components/ModuleHeader";

/** 设置模块布局：顶栏 + 全宽内容。 */
export default function SettingsLayout() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <ModuleHeader title="设置" />
      <Outlet />
    </div>
  );
}
