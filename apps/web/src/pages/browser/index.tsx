import { useKeepAliveActive } from "@/router/keepAlive";
import { BrowserView } from "./_/BrowserView";
import type { PageMeta } from "@/router/protectedRoute";

/**
 * `/browser` —— 浏览器主界面。
 * 模块 `meta.keepAlive` 在 `_layout`；切走后由 KeepAliveOutlet 隐藏保留。
 */
export default function BrowserPage() {
  const moduleActive = useKeepAliveActive();
  return <BrowserView moduleActive={moduleActive} />;
}

export const meta: PageMeta = {
  title: '浏览器',
  keepAlive: true,
};