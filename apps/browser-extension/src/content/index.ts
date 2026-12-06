import { sniffPage } from "./sniff";
import { MESSAGE } from "@/shared/messages";
import type { PageMediaReply, PageMediaSummary, SniffReply } from "@/shared/messages";

/** 统计当前页面里的图片/视频数量。只读 DOM，不注入任何 UI。 */
function summarizePage(): PageMediaSummary {
  // currentSrc 非空 = 浏览器已经解析出真实地址（排除用 CSS 背景/懒加载占位的空 img）
  const images = Array.from(document.images).filter((img) => img.currentSrc !== "");

  return {
    imageCount: images.length,
    videoCount: document.querySelectorAll("video").length,
    pageUrl: location.href,
    pageTitle: document.title,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === MESSAGE.pageMedia) {
    const reply: PageMediaReply = { ok: true, page: summarizePage() };
    sendResponse(reply);
    return;
  }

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
