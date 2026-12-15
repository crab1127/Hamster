/**
 * 网页截图：service worker 侧（迭代 25 / D-076）。
 *
 * 整页截图没有「一次成像」的低成本方案：`chrome.debugger` 能一次拍完，但要申请
 * `debugger` 权限、页面顶部还会常驻「正在调试」横条——为一张图付这个代价不值。
 * 所以走**逐屏拼接**：页面报尺寸 → sw 滚一屏截一屏 → 在 `OffscreenCanvas` 上按
 * 实际滚动位置拼起来。
 *
 * 几个绕不开的硬约束：
 * - `captureVisibleTab` 每秒最多 2 次（Chrome 的硬限流），每屏之间必须等，
 *   20 屏的页面大约要 10 秒；
 * - 只能截**当前窗口的活动标签页**，所以右键入口天然合适；
 * - 画布最长边 65535、整页上限取 30000 CSS 像素（跟服务端 32MB 上限一起兜底）；
 * - 固定定位元素由页面侧统一隐藏（见 `content/capture.ts`），否则每屏一条导航重影。
 */

import { MESSAGE } from "@/shared/messages";
import { t } from "@/i18n/core";
import type {
  CaptureMetricsReply,
  CaptureRegionReply,
  CaptureScrollReply,
  ScreenshotResult,
} from "@/shared/messages";
import { createScreenshot } from "./api";

/** 整页高度上限（CSS 像素）。再长用户也不会看，拼出来的 PNG 还会撞上体积上限。 */
export const MAX_CAPTURE_HEIGHT = 30_000;

/**
 * 两次 `captureVisibleTab` 之间的间隔。
 *
 * Chrome 的配额是每秒 2 次（`MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND`），
 * 卡在 500ms 会偶发 `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota exceeded`，
 * 留 50ms 余量。等待本身也让页面有机会渲染新滚动位置（懒加载图片）。
 */
const STEP_DELAY_MS = 550;

/** 与服务端 `MAX_SCREENSHOT_BYTES` 一致：超了先在上传前拦下，省一次白传。 */
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

export type ShotKind = "page" | "region";

export interface ShotSuccess {
  ok: true;
  assetId: string;
  deduped: boolean;
  /** 页面超过 `MAX_CAPTURE_HEIGHT`，只截了前 30000px。 */
  truncated: boolean;
  /** 拼了几屏（区域截图恒为 1）。 */
  frames: number;
}

export type ShotOutcome = ShotSuccess | { ok: false; error: string };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 给内容脚本发消息；页面没有内容脚本（`chrome://`、应用商店页）时回 null。 */
function ask<T>(tabId: number, payload: unknown): Promise<T | null> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, payload, (reply: unknown) => {
      if (chrome.runtime.lastError || !reply) {
        resolve(null);
        return;
      }
      resolve(reply as T);
    });
  });
}

/** dataURL → Blob。自己解码而不是 `fetch(dataURL)`：sw 里少一次异步往返，也不吃 CSP。 */
function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || !dataUrl.slice(0, comma).includes("base64")) {
    throw new Error(t("screenshot.unsupportedEncoding"));
  }
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: "image/png" });
}

/** 截当前窗口的可见区域。 */
function captureVisible(windowId: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    chrome.tabs.captureVisibleTab(windowId, { format: "png" }, (dataUrl) => {
      const error = chrome.runtime.lastError;
      if (error || !dataUrl) {
        reject(new Error(error?.message ?? t("screenshot.captureFailed")));
        return;
      }
      try {
        resolve(dataUrlToBlob(dataUrl));
      } catch (decodeError) {
        reject(decodeError instanceof Error ? decodeError : new Error(String(decodeError)));
      }
    });
  });
}

async function scrollTo(tabId: number, top: number): Promise<number> {
  const reply = await ask<CaptureScrollReply>(tabId, { type: MESSAGE.captureScroll, top });
  if (!reply?.ok) {
    throw new Error(reply?.error ?? t("screenshot.cannotScroll"));
  }
  return reply.result.scrollY;
}

/**
 * 整页截图：逐屏拼接。
 *
 * 拼接基准是**实际** `scrollY` 而不是计划的 `top`：滚到最后一屏时浏览器会
 * 把位置夹回 `pageHeight - viewportHeight`，按计划值贴图会错位。
 */
export async function captureFullPage(
  tab: chrome.tabs.Tab,
  pageUrl: string | undefined,
  title: string | undefined,
): Promise<ShotOutcome> {
  const tabId = tab.id;
  if (tabId === undefined) {
    return { ok: false, error: t("screenshot.noTab") };
  }

  const prepared = await ask<CaptureMetricsReply>(tabId, { type: MESSAGE.capturePrepare });
  if (!prepared) {
    return { ok: false, error: t("screenshot.pageNotCapturable") };
  }
  if (!prepared.ok) {
    return { ok: false, error: prepared.error };
  }

  const metrics = prepared.metrics;
  const limit = Math.min(metrics.pageHeight, MAX_CAPTURE_HEIGHT);
  const truncated = metrics.pageHeight > MAX_CAPTURE_HEIGHT;
  const step = Math.max(1, metrics.viewportHeight);

  let canvas: OffscreenCanvas | null = null;
  let context: OffscreenCanvasRenderingContext2D | null = null;
  let previousY = -1;
  let frames = 0;

  try {
    let top = 0;
    while (top < limit) {
      const scrollY = await scrollTo(tabId, top);
      // 滚不动了（`overflow: hidden` 锁死或已经到底）：再截只会得到重复画面。
      if (scrollY <= previousY) {
        break;
      }

      // 等配额 + 等浏览器把新滚动位置画出来。
      await delay(STEP_DELAY_MS);
      const blob = await captureVisible(tab.windowId);
      const bitmap = await createImageBitmap(blob);

      if (!canvas || !context) {
        canvas = new OffscreenCanvas(bitmap.width, Math.max(1, Math.round(limit * metrics.dpr)));
        context = canvas.getContext("2d");
        if (!context) {
          bitmap.close();
          throw new Error(t("screenshot.canvasFailed"));
        }
      }

      const offset = Math.round(scrollY * metrics.dpr);
      context.drawImage(bitmap, 0, Math.min(offset, canvas.height - bitmap.height));
      bitmap.close();

      frames += 1;
      previousY = scrollY;
      if (scrollY + step >= limit) {
        break;
      }
      top = scrollY + step;
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    // 无论成功失败都要还原：隐藏的导航栏、滚动位置都得还回去。
    await ask(tabId, { type: MESSAGE.captureRestore });
  }

  if (!canvas || frames === 0) {
    return { ok: false, error: t("screenshot.noFrames") };
  }

  const blob = await canvas.convertToBlob({ type: "image/png" });
  return upload(blob, pageUrl, title, "page", truncated, frames);
}

/**
 * 区域截图：先拍下干净的一帧，再让页面铺遮罩拖框，最后裁切。
 *
 * 顺序不能反——先出遮罩再截图，遮罩和提示条会一起印进图里。
 */
export async function captureRegionShot(
  tab: chrome.tabs.Tab,
  pageUrl: string | undefined,
  title: string | undefined,
): Promise<ShotOutcome> {
  const tabId = tab.id;
  if (tabId === undefined) {
    return { ok: false, error: t("screenshot.noTab") };
  }

  let frame: Blob;
  try {
    frame = await captureVisible(tab.windowId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  const selected = await ask<CaptureRegionReply>(tabId, { type: MESSAGE.captureRegion });
  if (!selected) {
    return { ok: false, error: t("screenshot.regionUnsupported") };
  }
  if (!selected.ok) {
    return { ok: false, error: selected.error };
  }

  const { region } = selected;
  try {
    const bitmap = await createImageBitmap(frame);
    // 选区是 CSS 像素，图是设备像素：按 dpr 放大后再夹进图内，防止越界画出黑边。
    const sx = Math.min(Math.round(region.x * region.dpr), Math.max(0, bitmap.width - 1));
    const sy = Math.min(Math.round(region.y * region.dpr), Math.max(0, bitmap.height - 1));
    const width = Math.max(1, Math.min(Math.round(region.width * region.dpr), bitmap.width - sx));
    const height = Math.max(1, Math.min(Math.round(region.height * region.dpr), bitmap.height - sy));

    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) {
      bitmap.close();
      return { ok: false, error: t("screenshot.canvasFailed") };
    }
    context.drawImage(bitmap, sx, sy, width, height, 0, 0, width, height);
    bitmap.close();

    const blob = await canvas.convertToBlob({ type: "image/png" });
    return upload(blob, pageUrl, title, "region", false, 1);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function upload(
  blob: Blob,
  pageUrl: string | undefined,
  title: string | undefined,
  kind: ShotKind,
  truncated: boolean,
  frames: number,
): Promise<ShotOutcome> {
  if (blob.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: t("screenshot.tooLarge", {
        size: Math.round(blob.size / 1024 / 1024),
      }),
    };
  }

  const reply = await createScreenshot(blob, { page_url: pageUrl, title, kind });
  if (!reply.ok) {
    return { ok: false, error: `${reply.code}: ${reply.message}` };
  }
  const result: ScreenshotResult = reply.data;
  return {
    ok: true,
    assetId: result.asset.id,
    deduped: result.deduped,
    truncated,
    frames,
  };
}
