import { translate } from "@/i18n";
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
    console.warn(translate("选择素材失败"), error);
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
    console.warn(translate("打开所在目录失败"), error);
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
    console.warn(translate("打开文件失败"), error);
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
    console.warn(translate("发送通知失败"), error);
  }
}

/** 订阅托盘“添加素材”，返回取消订阅函数。浏览器环境返回空操作。 */
export async function onTrayAddAssets(handler: () => void): Promise<UnlistenFn> {
  if (!isDesktop()) {
    return () => {};
  }
  return listen(TRAY_ADD_ASSETS_EVENT, () => handler());
}

/** 开机自启是否已注册；非桌面恒为 `false`。 */
export async function isAutostartEnabled(): Promise<boolean> {
  if (!isDesktop()) {
    return false;
  }
  try {
    const { isEnabled } = await import("@tauri-apps/plugin-autostart");
    return await isEnabled();
  } catch (error) {
    console.warn(translate("读取开机自启状态失败"), error);
    return false;
  }
}

/** 打开或关闭开机自启（后台 `--background`，不起主窗）。 */
export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (!isDesktop()) {
    return false;
  }
  try {
    const { enable, disable } = await import("@tauri-apps/plugin-autostart");
    if (enabled) {
      await enable();
    } else {
      await disable();
    }
    return true;
  } catch (error) {
    console.warn(translate("设置开机自启失败"), error);
    return false;
  }
}

export type McpCommandInfo = {
  /** Agent `command` 用的绝对路径。 */
  path: string;
  exists: boolean;
};

/** 解析本机 `hdm-mcp` 绝对路径；浏览器模式返回 `null`。 */
export async function resolveMcpCommand(): Promise<McpCommandInfo | null> {
  if (!isDesktop()) {
    return null;
  }
  try {
    return await invoke<McpCommandInfo>("resolve_mcp_command");
  } catch (error) {
    console.warn(translate("解析 hdm-mcp 路径失败"), error);
    return null;
  }
}

/** 生成可粘贴的 MCP JSON；优先填绝对路径。 */
export function formatMcpConfigSnippet(command: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        "hdm-assets": {
          command,
          args: [] as string[],
        },
      },
    },
    null,
    2,
  );
}

export type ExtensionDirInfo = {
  path: string;
  exists: boolean;
};

/** 安装包内浏览器扩展目录；浏览器模式返回 `null`。 */
export async function resolveExtensionDir(): Promise<ExtensionDirInfo | null> {
  if (!isDesktop()) {
    return null;
  }
  try {
    return await invoke<ExtensionDirInfo>("resolve_extension_dir");
  } catch (error) {
    console.warn(translate("解析扩展目录失败"), error);
    return null;
  }
}

/** 在资源管理器中打开扩展目录。 */
export async function revealExtensionDir(): Promise<boolean> {
  if (!isDesktop()) {
    return false;
  }
  try {
    await invoke("reveal_extension_dir");
    return true;
  } catch (error) {
    console.warn(translate("打开扩展目录失败"), error);
    return false;
  }
}
