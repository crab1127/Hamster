import { sniffPage } from "./sniff";
import { MESSAGE } from "@/shared/messages";
import type { SniffReply } from "@/shared/messages";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === MESSAGE.sniff) {
    try {
      const reply: SniffReply = { ok: true, result: sniffPage() };
      sendResponse(reply);
    } catch (error) {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } satisfies SniffReply);
    }
  }
});
