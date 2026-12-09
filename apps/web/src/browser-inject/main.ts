/**
 * 嵌入式 WebView 注入包入口（IIFE）。
 * 由桌面端 initialization_script 引入后调用 __HDM_MOUNT_SNIFF_OVERLAY__(label)。
 */
import { mountSniffOverlay } from "./mount";

window.__HDM_MOUNT_SNIFF_OVERLAY__ = (label: string) => {
  try {
    const run = () => mountSniffOverlay(label);
    if (document.documentElement) run();
    else document.addEventListener("DOMContentLoaded", run, { once: true });
  } catch (err) {
    console.warn("[HDM] sniff overlay mount failed:", err);
  }
};
