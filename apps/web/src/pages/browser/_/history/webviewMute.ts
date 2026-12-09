import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/lib/env";
import { buildWebviewLabel } from "./webviewLabel";

export async function setEmbeddedWebviewMuted(
  tabId: string,
  muted: boolean,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_embedded_webview_muted", {
    label: buildWebviewLabel(tabId),
    muted,
  });
}
