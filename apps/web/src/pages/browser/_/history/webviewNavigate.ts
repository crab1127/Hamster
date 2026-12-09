import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/lib/env";
import { buildWebviewLabel } from "./webviewLabel";

export async function navigateEmbeddedWebview(
  tabId: string,
  url: string,
): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke("navigate_embedded_webview", {
      label: buildWebviewLabel(tabId),
      url,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("webview not found")) return;
    throw err;
  }
}
