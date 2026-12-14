/** 浮层面板位置 / 尺寸：可拖可缩放，记在 localStorage。 */

export interface PanelGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

const STORAGE_KEY = "hdm-sniff-panel-geometry";

export const PANEL_MIN_W = 320;
export const PANEL_MIN_H = 360;
export const PANEL_MAX_W = 720;
export const PANEL_FAB_GAP = 64;

function viewport(): { vw: number; vh: number } {
  return {
    vw: typeof window !== "undefined" ? window.innerWidth : 1280,
    vh: typeof window !== "undefined" ? window.innerHeight : 800,
  };
}

export function defaultGeometry(): PanelGeometry {
  const { vw, vh } = viewport();
  const w = Math.min(400, vw - 32);
  const h = Math.min(560, vh - 120);
  return {
    w,
    h,
    x: Math.max(8, vw - w - 20),
    y: Math.max(8, vh - h - PANEL_FAB_GAP - 24),
  };
}

export function clampGeometry(g: PanelGeometry): PanelGeometry {
  const { vw, vh } = viewport();
  const maxW = Math.min(PANEL_MAX_W, vw - 16);
  const maxH = Math.min(Math.floor(vh * 0.9), vh - 24);
  const w = Math.min(maxW, Math.max(PANEL_MIN_W, g.w));
  const h = Math.min(maxH, Math.max(PANEL_MIN_H, g.h));
  const x = Math.min(Math.max(8, g.x), Math.max(8, vw - w - 8));
  const y = Math.min(Math.max(8, g.y), Math.max(8, vh - h - 8));
  return { x, y, w, h };
}

export function loadGeometry(): PanelGeometry {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return clampGeometry(defaultGeometry());
    const parsed = JSON.parse(raw) as Partial<PanelGeometry>;
    if (
      typeof parsed.x !== "number" ||
      typeof parsed.y !== "number" ||
      typeof parsed.w !== "number" ||
      typeof parsed.h !== "number"
    ) {
      return clampGeometry(defaultGeometry());
    }
    return clampGeometry({
      x: parsed.x,
      y: parsed.y,
      w: parsed.w,
      h: parsed.h,
    });
  } catch {
    return clampGeometry(defaultGeometry());
  }
}

export function saveGeometry(g: PanelGeometry): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clampGeometry(g)));
  } catch {
    // private mode / quota
  }
}
