import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/lib/env";
import { buildWebviewLabel } from "./webviewLabel";

/** 在嵌入页内用 Chromium 原生 window.find 查找并高亮；找不到时从头再试一次（环绕）。 */
export async function findInEmbeddedWebview(
  tabId: string,
  query: string,
  backwards = false,
): Promise<void> {
  if (!isTauri()) return;
  const q = query.trim();
  if (!q) return;
  const script =
    `(function(){try{var q=${JSON.stringify(q)};var b=${backwards ? "true" : "false"};` +
    `var ok=false;try{ok=window.find(q,false,b,true);}catch(e){}` +
    `if(!ok){try{window.getSelection().removeAllRanges();}catch(e){}try{window.find(q,false,b,true);}catch(e){}}` +
    `}catch(e){}})()`;
  await invoke("eval_in_webview", {
    label: buildWebviewLabel(tabId),
    script,
  });
}
