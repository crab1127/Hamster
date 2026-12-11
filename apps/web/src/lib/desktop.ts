import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";

/**
 * 桌面壳能力的最小封装。
 *
 * 这里只“拿路径 / 开目录 / 发通知”，任何业务动作都仍然走服务端 HTTP，
 * 保证同一套前端在浏览器里也能跑（只缺原生对话框）。
 */

/** 托盘菜单“添加素材”的事件名，与 `apps/desktop/src/commands.rs` 中的常量保持一致。 */
export const TRAY_ADD_ASSETS_EVENT = "tray://add-assets";

export type AssetPickMode = "files" | "folders";

export const isDesktop = isTauri;

/**
 * 弹出原生文件/文件夹选择框。用户取消、非桌面环境、命令失败都返回空数组，
 * 调用方只需要判断“有没有拿到路径”。
 */
export async function pickAssets(mode: AssetPickMode): Promise<string[]> {
  if (!isDesktop()) {
    return [];
  }
  try {
    return await invoke<string[]>("pick_assets", { mode });
  } catch (error) {
    console.warn("选择素材失败", error);
    return [];
  }
}

/** 在系统文件管理器里定位文件；失败只打日志，不打断界面。 */
export async function revealPath(path: string): Promise<void> {
  if (!isDesktop()) {
    return;
  }
  try {
    await invoke("reveal_path", { path });
  } catch (error) {
    console.warn("打开所在目录失败", error);
  }
}

/**
 * 用系统默认程序打开文件。
 *
 * 返回是否成功：浏览器端恒为 `false`，调用方据此退回「在浏览器打开」。
 */
export async function openPath(path: string): Promise<boolean> {
  if (!isDesktop() || !path) {
    return false;
  }
  try {
    await invoke("open_path", { path });
    return true;
  } catch (error) {
    console.warn("打开文件失败", error);
    return false;
  }
}

/** 发一条系统通知；系统未授权时静默失败。 */
export async function notify(title: string, body: string): Promise<void> {
  if (!isDesktop()) {
    return;
  }
  try {
    await invoke("notify", { title, body });
  } catch (error) {
    console.warn("发送通知失败", error);
  }
}

/** 订阅托盘“添加素材”，返回取消订阅函数。浏览器环境返回空操作。 */
export async function onTrayAddAssets(handler: () => void): Promise<UnlistenFn> {
  if (!isDesktop()) {
    return () => {};
  }
  return listen(TRAY_ADD_ASSETS_EVENT, () => handler());
}
