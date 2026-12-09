import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/lib/env";
import { buildWebviewLabel } from "./webviewLabel";

export async function reloadEmbeddedWebview(tabId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("eval_in_webview", {
    label: buildWebviewLabel(tabId),
    script: "location.reload()",
  });
}
