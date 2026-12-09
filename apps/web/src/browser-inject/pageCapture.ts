/** 整页截图：隐藏 fixed、滚动、还原。 */

const HIDE_CLASS = "hdm-capture-hidden";
const STYLE_ID = "hdm-capture-style";

let restoreScrollY: number | null = null;

export interface CaptureMetrics {
  scrollY: number;
  viewportHeight: number;
  viewportWidth: number;
  pageHeight: number;
  dpr: number;
  scrollable: boolean;
}

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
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

export function prepareCapture(): CaptureMetrics {
  restoreScrollY = window.scrollY;
  ensureStyle();
  const body = document.body;
  if (body) {
    for (const element of Array.from(body.querySelectorAll<HTMLElement>("*"))) {
      const position = window.getComputedStyle(element).position;
      if (position === "fixed" || position === "sticky") {
        element.classList.add(HIDE_CLASS);
      }
    }
  }
  const height = pageHeight();
  return {
    scrollY: Math.round(window.scrollY),
    viewportHeight: Math.round(window.innerHeight),
    viewportWidth: Math.round(window.innerWidth),
    pageHeight: Math.round(height),
    dpr: window.devicePixelRatio || 1,
    scrollable: height - window.innerHeight > 2,
  };
}

export function scrollForCapture(top: number): number {
  window.scrollTo({ top, left: 0, behavior: "auto" });
  return Math.round(window.scrollY);
}

export function restoreCapture() {
  for (const element of Array.from(
    document.querySelectorAll<HTMLElement>(`.${HIDE_CLASS}`),
  )) {
    element.classList.remove(HIDE_CLASS);
  }
  document.getElementById(STYLE_ID)?.remove();
  if (restoreScrollY !== null) {
    window.scrollTo({ top: restoreScrollY, left: 0, behavior: "auto" });
    restoreScrollY = null;
  }
}
