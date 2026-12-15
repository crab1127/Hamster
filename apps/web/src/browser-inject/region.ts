import { translate } from "@/i18n";
/** 区域框选（视口 CSS 像素）。确认后 resolve，Esc/取消 reject。 */

export interface CaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_SELECTION = 8;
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

export function selectRegion(): Promise<CaptureRegion> {
  return new Promise((resolve, reject) => {
    const dpr = window.devicePixelRatio || 1;
    const clamp = (value: number, min: number, max: number) =>
      Math.min(Math.max(value, min), Math.max(min, max));

    const overlay = document.createElement("div");
    overlay.setAttribute("data-hdm-region", "1");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(15,23,42,0.45);user-select:none;touch-action:none;";

    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;display:none;box-sizing:border-box;border:1px solid #60a5fa;background:rgba(59,130,246,0.14);box-shadow:0 0 0 9999px rgba(15,23,42,0.45);cursor:move;pointer-events:none;";

    const handles: HTMLDivElement[] = [];
    for (const [direction, cursor] of HANDLES) {
      const handle = document.createElement("div");
      handle.dataset.hdmHandle = direction;
      handle.style.cssText = `position:fixed;display:none;width:10px;height:10px;box-sizing:border-box;border-radius:2px;border:1px solid #3b82f6;background:#fff;cursor:${cursor};transform:translate(-50%,-50%);pointer-events:auto;touch-action:none;`;
      handles.push(handle);
    }

    const bar = document.createElement("div");
    bar.style.cssText =
      "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);display:none;align-items:center;gap:10px;padding:6px 8px 6px 12px;border-radius:9999px;background:rgba(15,23,42,0.92);color:#fff;font:12px/1.5 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);pointer-events:auto;";

    const sizeLabel = document.createElement("span");
    sizeLabel.textContent = "0 × 0";
    sizeLabel.style.cssText = "font-variant-numeric:tabular-nums;opacity:.9";

    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.textContent = translate("确认");
    confirmButton.style.cssText =
      "padding:3px 12px;border:0;border-radius:9999px;background:#3b82f6;color:#fff;font:inherit;cursor:pointer;";

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = translate("取消");
    cancelButton.style.cssText =
      "padding:3px 12px;border:0;border-radius:9999px;background:rgba(255,255,255,.14);color:#fff;font:inherit;cursor:pointer;";

    bar.append(sizeLabel, confirmButton, cancelButton);

    const hint = document.createElement("div");
    hint.textContent = translate("拖框选择区域，松开后可调整 · Esc 取消");
    hint.style.cssText =
      "position:fixed;left:50%;top:16px;transform:translateX(-50%);padding:4px 10px;border-radius:9999px;background:rgba(15,23,42,0.85);color:#fff;font:12px/1.5 system-ui,sans-serif;pointer-events:none;";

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
        overlay.style.background = "rgba(15,23,42,0.45)";
        for (const handle of handles) handle.style.display = "none";
        return;
      }
      box.style.display = "block";
      box.style.left = `${rect.x}px`;
      box.style.top = `${rect.y}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
      box.style.pointerEvents = "auto";
      overlay.style.background = "transparent";
      sizeLabel.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
      bar.style.display = "flex";
      hint.textContent = translate("拖动框移动 · 把手改大小 · Enter 确认");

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
        const point = anchor[handle.dataset.hdmHandle ?? ""];
        if (!point) continue;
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
      if (direction.includes("w")) left = clamp(base.x + dx, 0, right - MIN_SELECTION);
      if (direction.includes("e"))
        right = clamp(base.x + base.width + dx, left + MIN_SELECTION, window.innerWidth);
      if (direction.includes("n")) top = clamp(base.y + dy, 0, bottom - MIN_SELECTION);
      if (direction.includes("s"))
        bottom = clamp(base.y + base.height + dy, top + MIN_SELECTION, window.innerHeight);
      return { x: left, y: top, width: right - left, height: bottom - top };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!mode) return;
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
      if (!mode) return;
      const drew = mode === "draw";
      mode = null;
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
        hint.textContent = translate("选区太小，拖一个大一点的框");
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
      reject(new Error(translate("已取消")));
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
      if (SCROLL_KEYS.has(event.key)) event.preventDefault();
    }

    overlay.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      const handleDirection = target.dataset.hdmHandle;
      if (handleDirection && rect) {
        event.preventDefault();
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
      if (target === bar || bar.contains(target)) return;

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

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("wheel", blockScroll, { passive: false });
    window.addEventListener("touchmove", blockScroll, { passive: false });
    document.addEventListener("keydown", onKeyDown, true);
  });
}
