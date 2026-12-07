import { sniffPage } from "./sniff";
import { extractClip } from "./clip";
import { prepareCapture, restoreCapture, scrollForCapture, selectRegion } from "./capture";
import { MESSAGE } from "@/shared/messages";
import type {
  CaptureMetricsReply,
  CaptureRegionReply,
  CaptureScrollReply,
  PageMediaReply,
  PageMediaSummary,
  SniffReply,
} from "@/shared/messages";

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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    return;
  }

  // 剪藏：正文提取在页面里做（已登录、已渲染的 DOM），提取失败由调用方退回「只存链接」。
  if (message?.type === MESSAGE.clipExtract) {
    sendResponse(extractClip());
    return;
  }

  // ============ 网页截图（迭代 25）============
  // 尺寸与滚动都由页面自己做：service worker 看不见 DOM，只能问页面。
  if (message?.type === MESSAGE.capturePrepare) {
    try {
      sendResponse({ ok: true, metrics: prepareCapture() } satisfies CaptureMetricsReply);
    } catch (error) {
      sendResponse({ ok: false, error: errorText(error) } satisfies CaptureMetricsReply);
    }
    return;
  }

  if (message?.type === MESSAGE.captureScroll) {
    try {
      const result = scrollForCapture(typeof message.top === "number" ? message.top : 0);
      sendResponse({ ok: true, result } satisfies CaptureScrollReply);
    } catch (error) {
      sendResponse({ ok: false, error: errorText(error) } satisfies CaptureScrollReply);
    }
    return;
  }

  if (message?.type === MESSAGE.captureRestore) {
    restoreCapture();
    sendResponse({ ok: true });
    return;
  }

  // 区域截图：要等用户拖完框，必须返回 true 把消息通道留到异步回调。
  if (message?.type === MESSAGE.captureRegion) {
    selectRegion()
      .then((region) => sendResponse({ ok: true, region } satisfies CaptureRegionReply))
      .catch((error: unknown) =>
        sendResponse({ ok: false, error: errorText(error) } satisfies CaptureRegionReply),
      );
    return true;
  }
});
