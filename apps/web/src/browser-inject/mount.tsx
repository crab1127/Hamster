import { createRoot, type Root } from "react-dom/client";
import { App } from "./App";
import {
  installCaptureRpc,
  setCaptureVisibilityHandler,
  uninstallCaptureRpc,
} from "./captureRpc";
import { OVERLAY_CSS } from "./styles";

const HOST_ATTR = "data-hdm-sniff-overlay";

let root: Root | null = null;

/** 在 Shadow DOM 中挂载 React 浮层（与站点 CSS 隔离）。 */
export function mountSniffOverlay(label: string) {
  if (window.__HDM_SNIFF_OVERLAY_MOUNTED__) return;
  window.__HDM_SNIFF_OVERLAY_MOUNTED__ = true;

  let host = document.querySelector(`[${HOST_ATTR}]`) as HTMLElement | null;
  if (!host) {
    host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "");
    (document.documentElement || document.body).appendChild(host);
  }

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  shadow.innerHTML = "";

  const style = document.createElement("style");
  style.textContent = OVERLAY_CSS;
  shadow.appendChild(style);

  const mountPoint = document.createElement("div");
  shadow.appendChild(mountPoint);

  installCaptureRpc();
  setCaptureVisibilityHandler((visible) => {
    host!.classList.toggle("host-hidden", !visible);
  });

  root?.unmount();
  root = createRoot(mountPoint);
  root.render(<App label={label} />);
}

/** 测试 / 热更新用：卸掉浮层与 RPC。 */
export function unmountSniffOverlay() {
  uninstallCaptureRpc();
  root?.unmount();
  root = null;
  window.__HDM_SNIFF_OVERLAY_MOUNTED__ = false;
  document.querySelector(`[${HOST_ATTR}]`)?.remove();
}
