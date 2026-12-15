/**
 * 网页截图：页面侧的一半（迭代 25 / D-076）。
 *
 * 分工是刻意的：
 * - **页面里**能拿到真实布局（`scrollHeight`、`devicePixelRatio`、哪些元素是 `fixed`），
 *   也能铺遮罩让用户拖框——但页面自己画不出整屏图像；
 * - **service worker** 有 `captureVisibleTab`，但看不见 DOM。
 *
 * 所以整页截图是「页面报尺寸 → sw 逐屏截 → 页面滚下一屏」，拼图在 sw 的
 * `OffscreenCanvas` 里做（见 `background/screenshot.ts`）。
 *
 * 三个必须处理的现实问题：
 * 1. `position: fixed / sticky` 的元素每屏都会重画，拼起来是一条条重影的导航栏 →
 *    截图期间统统一隐藏，截完还原。
 * 2. 有些站点把 `html/body` 锁成 `overflow: hidden`（弹窗库很常见），程序滚动无效 →
 *    先探测，滚不动就只截可见区域，别拼出一堆重复画面。
 * 3. 用户可能在页面中部触发截图，截完要滚回原位，不能把人晾在页脚。
 */

import type {
  CaptureMetrics,
  CaptureRegion,
  CaptureScrollResult,
} from "@/shared/messages";
import { t } from "@/i18n/core";

/** 隐藏固定元素的 class：只加 `visibility:hidden`，不碰布局（`display:none` 会让整页跳动）。 */
const HIDE_CLASS = "mediaforge-capture-hidden";
const STYLE_ID = "mediaforge-capture-style";

/** 记录进入截图模式前的滚动位置，还原时用。 */
let restoreScrollY: number | null = null;

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  // `!important` 要压过站点自己的 `visibility` 规则（很多导航栏用内联样式）。
  style.textContent = `.${HIDE_CLASS}{visibility:hidden!important}`;
  document.documentElement.append(style);
}

function pageHeight(): number {
  const doc = document.documentElement;
  const body = document.body;
  return Math.max(
    doc?.scrollHeight ?? 0,
    body?.scrollHeight ?? 0,
    window.innerHeight,
  );
}

/** 进入截图模式：隐藏固定元素并回传尺寸。 */
export function prepareCapture(): CaptureMetrics {
  restoreScrollY = window.scrollY;
  ensureStyle();

  const body = document.body;
  if (body) {
    // 一次遍历，顺手把 fixed / sticky 全标掉。用 `children` 递归会漏 shadow DOM，
    // 但页面主体（导航、侧栏、悬浮按钮）都在普通 DOM 里，够用且不会误伤。
    for (const element of Array.from(body.querySelectorAll<HTMLElement>("*"))) {
      const position = window.getComputedStyle(element).position;
      if (position === "fixed" || position === "sticky") {
        element.classList.add(HIDE_CLASS);
      }
    }
  }

  const height = pageHeight();
  const scrollable = height - window.innerHeight > 2;

  return {
    scrollY: Math.round(window.scrollY),
    viewportHeight: Math.round(window.innerHeight),
    viewportWidth: Math.round(window.innerWidth),
    pageHeight: Math.round(height),
    dpr: window.devicePixelRatio || 1,
    scrollable,
  };
}

/** 滚到指定位置并回传**实际**位置：到底了浏览器会自己夹住。 */
export function scrollForCapture(top: number): CaptureScrollResult {
  window.scrollTo({ top, left: 0, behavior: "auto" });
  return { scrollY: Math.round(window.scrollY) };
}

/** 还原页面：取消隐藏、删掉注入的样式、滚回原位。 */
export function restoreCapture(): void {
  for (const element of Array.from(document.querySelectorAll<HTMLElement>(`.${HIDE_CLASS}`))) {
    element.classList.remove(HIDE_CLASS);
  }
  document.getElementById(STYLE_ID)?.remove();
  if (restoreScrollY !== null) {
    window.scrollTo({ top: restoreScrollY, left: 0, behavior: "auto" });
    restoreScrollY = null;
  }
}

/** 选区矩形，单位是视口 CSS 像素（截图是设备像素，裁切时再乘 dpr）。 */
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 拖出来的框至少这么大才算选区；再小基本是误点。 */
const MIN_SELECTION = 8;

/** 八个缩放把手：方向上沿用了 CSS 里的方位缩写。 */
const HANDLES = [
  ["nw", "nwse-resize"],
  ["n", "ns-resize"],
  ["ne", "nesw-resize"],
  ["e", "ew-resize"],
  ["se", "nwse-resize"],
  ["s", "ns-resize"],
  ["sw", "nesw-resize"],
  ["w", "ew-resize"],
] as const;

/** 拖动过程中要挡住的滚动键：画面一动，裁切坐标就和那一帧对不上了。 */
const SCROLL_KEYS = new Set([
  " ",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/**
 * 区域截图：铺一层遮罩，拖框 → **调整** → 确认。
 *
 * 拖完直接生效是不够的：手一抖框就偏了，用户只能重来。所以松手后框留在原地，
 * 内部可整体拖动、八个把手可改大小，按「确认」/Enter/双击才真正裁切，Esc 或
 * 「取消」随时放弃。右上角实时显示尺寸，用户能确认自己框的是不是想要的区域。
 *
 * 遮罩是**后加**的——service worker 先 `captureVisibleTab` 拿到干净的一帧，
 * 再让页面出遮罩，所以框和半透明黑底不会印在截图里。也正因为在调整期间
 * 这一帧已经冻住了，滚动必须挡住（滚轮 / 触摸 / 空格翻页），否则裁出来的是另一块画面。
 */
export function selectRegion(): Promise<CaptureRegion> {
  return new Promise((resolve, reject) => {
    const dpr = window.devicePixelRatio || 1;

    const clamp = (value: number, min: number, max: number) =>
      Math.min(Math.max(value, min), Math.max(min, max));

    const overlay = document.createElement("div");
    overlay.setAttribute("data-mediaforge-region", "1");
    overlay.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:2147483647",
      "cursor:crosshair",
      "background:rgba(15,23,42,0.45)",
      "user-select:none",
      "touch-action:none",
    ].join(";");

    // 框本身只负责两块：蓝色描边 + 用超大 box-shadow 压暗框外。
    const box = document.createElement("div");
    box.style.cssText = [
      "position:fixed",
      "display:none",
      "box-sizing:border-box",
      "border:1px solid #60a5fa",
      "background:rgba(59,130,246,0.14)",
      "box-shadow:0 0 0 9999px rgba(15,23,42,0.45)",
      "cursor:move",
      "pointer-events:none",
    ].join(";");

    const handles: HTMLDivElement[] = [];
    for (const [direction, cursor] of HANDLES) {
      const handle = document.createElement("div");
      handle.dataset.mfHandle = direction;
      handle.style.cssText = [
        "position:fixed",
        "display:none",
        "width:10px",
        "height:10px",
        "box-sizing:border-box",
        "border-radius:2px",
        "border:1px solid #3b82f6",
        "background:#fff",
        `cursor:${cursor}`,
        "transform:translate(-50%,-50%)",
        "pointer-events:auto",
        "touch-action:none",
      ].join(";");
      handles.push(handle);
    }

    const bar = document.createElement("div");
    bar.style.cssText = [
      "position:fixed",
      "left:50%",
      "bottom:24px",
      "transform:translateX(-50%)",
      "display:none",
      "align-items:center",
      "gap:10px",
      "padding:6px 8px 6px 12px",
      "border-radius:9999px",
      "background:rgba(15,23,42,0.92)",
      "color:#fff",
      "font:12px/1.5 system-ui,sans-serif",
      "box-shadow:0 8px 24px rgba(0,0,0,.35)",
      "pointer-events:auto",
    ].join(";");

    const sizeLabel = document.createElement("span");
    sizeLabel.textContent = "0 × 0";
    sizeLabel.style.cssText = "font-variant-numeric:tabular-nums;opacity:.9";

    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.textContent = t("capture.confirm");
    confirmButton.style.cssText = [
      "padding:3px 12px",
      "border:0",
      "border-radius:9999px",
      "background:#3b82f6",
      "color:#fff",
      "font:inherit",
      "cursor:pointer",
    ].join(";");

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = t("capture.cancel");
    cancelButton.style.cssText = [
      "padding:3px 12px",
      "border:0",
      "border-radius:9999px",
      "background:rgba(255,255,255,.14)",
      "color:#fff",
      "font:inherit",
      "cursor:pointer",
    ].join(";");

    bar.append(sizeLabel, confirmButton, cancelButton);

    const hint = document.createElement("div");
    hint.textContent = t("capture.hintDraw");
    hint.style.cssText = [
      "position:fixed",
      "left:50%",
      "top:16px",
      "transform:translateX(-50%)",
      "padding:4px 10px",
      "border-radius:9999px",
      "background:rgba(15,23,42,0.85)",
      "color:#fff",
      "font:12px/1.5 system-ui,sans-serif",
      "pointer-events:none",
    ].join(";");

    overlay.append(box, ...handles, bar, hint);
    document.documentElement.append(overlay);

    let rect: Rect | null = null;
    let mode: "draw" | "move" | "resize" | null = null;
    let direction = "";
    let pointerStart = { x: 0, y: 0 };
    let base: Rect = { x: 0, y: 0, width: 0, height: 0 };

    const applyRect = () => {
      if (!rect) {
        box.style.display = "none";
        bar.style.display = "none";
        // 还没框时靠整层半透明让用户看出「现在在截图模式」。
        overlay.style.background = "rgba(15,23,42,0.45)";
        for (const handle of handles) {
          handle.style.display = "none";
        }
        return;
      }

      box.style.display = "block";
      box.style.left = `${rect.x}px`;
      box.style.top = `${rect.y}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
      box.style.pointerEvents = "auto";

      // 框已经出现，全屏底色退成透明：否则框内会被自己压暗一层，看不清选的是哪块。
      overlay.style.background = "transparent";

      sizeLabel.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
      bar.style.display = "flex";
      hint.textContent = t("capture.hintAdjust");

      const anchor: Record<string, [number, number]> = {
        nw: [rect.x, rect.y],
        n: [rect.x + rect.width / 2, rect.y],
        ne: [rect.x + rect.width, rect.y],
        e: [rect.x + rect.width, rect.y + rect.height / 2],
        se: [rect.x + rect.width, rect.y + rect.height],
        s: [rect.x + rect.width / 2, rect.y + rect.height],
        sw: [rect.x, rect.y + rect.height],
        w: [rect.x, rect.y + rect.height / 2],
      };
      for (const handle of handles) {
        const point = anchor[handle.dataset.mfHandle ?? ""];
        if (!point) {
          continue;
        }
        handle.style.display = "block";
        handle.style.left = `${point[0]}px`;
        handle.style.top = `${point[1]}px`;
      }
    };

    const resizeRect = (dx: number, dy: number): Rect => {
      let left = base.x;
      let top = base.y;
      let right = base.x + base.width;
      let bottom = base.y + base.height;
      // 拖左/上边时框可能被拖过对边：用 MIN_SELECTION 当最小夹持，不让它翻面。
      if (direction.includes("w")) {
        left = clamp(base.x + dx, 0, right - MIN_SELECTION);
      }
      if (direction.includes("e")) {
        right = clamp(base.x + base.width + dx, left + MIN_SELECTION, window.innerWidth);
      }
      if (direction.includes("n")) {
        top = clamp(base.y + dy, 0, bottom - MIN_SELECTION);
      }
      if (direction.includes("s")) {
        bottom = clamp(base.y + base.height + dy, top + MIN_SELECTION, window.innerHeight);
      }
      return { x: left, y: top, width: right - left, height: bottom - top };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!mode) {
        return;
      }
      const dx = event.clientX - pointerStart.x;
      const dy = event.clientY - pointerStart.y;

      if (mode === "draw") {
        const left = clamp(Math.min(pointerStart.x, event.clientX), 0, window.innerWidth);
        const top = clamp(Math.min(pointerStart.y, event.clientY), 0, window.innerHeight);
        rect = {
          x: left,
          y: top,
          width: clamp(Math.abs(dx), 0, window.innerWidth - left),
          height: clamp(Math.abs(dy), 0, window.innerHeight - top),
        };
      } else if (mode === "move" && rect) {
        rect = {
          ...rect,
          x: clamp(base.x + dx, 0, window.innerWidth - base.width),
          y: clamp(base.y + dy, 0, window.innerHeight - base.height),
        };
      } else if (mode === "resize") {
        rect = resizeRect(dx, dy);
      }
      applyRect();
    };

    const onPointerUp = () => {
      if (!mode) {
        return;
      }
      const drew = mode === "draw";
      mode = null;
      // 手抖点一下：不留一个 3px 的框让人去调，直接当没框过。
      if (drew && rect && (rect.width < MIN_SELECTION || rect.height < MIN_SELECTION)) {
        rect = null;
        applyRect();
      }
    };

    const cleanup = () => {
      overlay.remove();
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("wheel", blockScroll);
      window.removeEventListener("touchmove", blockScroll);
    };

    const confirm = () => {
      if (!rect || rect.width < 4 || rect.height < 4) {
        hint.textContent = t("capture.tooSmall");
        return;
      }
      const region: CaptureRegion = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        dpr,
      };
      cleanup();
      resolve(region);
    };

    const cancel = () => {
      cleanup();
      reject(new Error(t("capture.cancelled")));
    };

    function blockScroll(event: Event) {
      event.preventDefault();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        confirm();
        return;
      }
      if (SCROLL_KEYS.has(event.key)) {
        event.preventDefault();
      }
    }

    overlay.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) {
        return;
      }
      const target = event.target as HTMLElement;
      const handleDirection = target.dataset.mfHandle;

      // 把手优先于框本身：把手压在框的边上，事件先命中它。
      if (handleDirection && rect) {
        event.preventDefault();
        // 捕获指针，鼠标划出窗口再松手也能收到 pointerup，不会留下无主遮罩。
        overlay.setPointerCapture(event.pointerId);
        mode = "resize";
        direction = handleDirection;
        pointerStart = { x: event.clientX, y: event.clientY };
        base = { ...rect };
        return;
      }
      if (target === box && rect) {
        event.preventDefault();
        overlay.setPointerCapture(event.pointerId);
        mode = "move";
        pointerStart = { x: event.clientX, y: event.clientY };
        base = { ...rect };
        return;
      }
      // 工具条上的按钮自己处理点击，别当成「重新拖框」。
      if (target === bar || bar.contains(target)) {
        return;
      }

      event.preventDefault();
      overlay.setPointerCapture(event.pointerId);
      mode = "draw";
      pointerStart = { x: event.clientX, y: event.clientY };
      base = { x: 0, y: 0, width: 0, height: 0 };
      rect = null;
      applyRect();
    });

    box.addEventListener("dblclick", (event) => {
      event.preventDefault();
      confirm();
    });
    confirmButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      confirm();
    });
    cancelButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    });

    overlay.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("wheel", blockScroll, { passive: false });
    window.addEventListener("touchmove", blockScroll, { passive: false });
    document.addEventListener("keydown", onKeyDown, true);
  });
}
