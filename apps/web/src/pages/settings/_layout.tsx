import { Outlet } from "react-router-dom";
import { ModuleHeader } from "@/components/ModuleHeader";
import type { PageMeta } from "@/router/protectedRoute";

export const meta: PageMeta = {
  keepAlive: true,
};

/** 设置模块布局：顶栏 + 全宽内容。 */
export default function SettingsLayout() {
  return (
    <>
      <ModuleHeader title="设置" />
      <Outlet />
    </>
  );
}
