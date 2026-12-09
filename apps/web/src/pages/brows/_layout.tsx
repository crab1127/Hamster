import { Outlet } from "react-router-dom";
import { ModuleHeader } from "@/components/ModuleHeader";

/** 浏览器模块布局：顶栏 + 全宽内容。 */
export default function BrowsLayout() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <ModuleHeader title="浏览器" />
      <Outlet />
    </div>
  );
}
