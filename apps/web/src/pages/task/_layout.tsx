import { Outlet } from "react-router-dom";
import { ModuleHeader } from "@/components/ModuleHeader";

/** 任务中心模块布局：顶栏 + 全宽内容。 */
export default function TaskLayout() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <ModuleHeader title="任务中心" />
      <Outlet />
    </div>
  );
}
