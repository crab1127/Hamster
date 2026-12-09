import { Outlet } from "react-router-dom";

/** 浏览器模块布局：自带 Tab/地址栏，不套 ModuleHeader。 */
export default function BrowserLayout() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <Outlet />
    </div>
  );
}
