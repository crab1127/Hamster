import { translate } from "@/i18n";
import { useKeepAliveActive } from "@/router/keepAlive";
import { BrowserView } from "./_/BrowserView";
import type { PageMeta } from "@/router/pageRoute";

/**
 * `/browser` —— 浏览器主界面。
 * 模块 `meta.keepAlive` 在 `_layout`；切走后由 KeepAliveOutlet 隐藏保留。
 */
export default function BrowserPage() {
  const moduleActive = useKeepAliveActive();
  return <BrowserView moduleActive={moduleActive} />;
}

export const meta: PageMeta = {
  title: translate("浏览器"),
  keepAlive: true,
};