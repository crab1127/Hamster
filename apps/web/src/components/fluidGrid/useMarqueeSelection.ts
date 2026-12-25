import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";

/** 选框矩形，坐标是「虚拟内容层」的局部坐标（左上角为原点）。 */
export interface MarqueeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 用于几何命中的卡片矩形（内容层局部坐标）。 */
export interface MarqueeItemRect extends MarqueeRect {
  id: string;
}

export interface MarqueeOptions {
  /** 是否启用（列表视图或不传框选回调时关掉）。 */
  enabled?: boolean;
  /** 滚动容器：只用于自动滚动的边缘判定。 */
  scrollRef: RefObject<HTMLElement | null>;
  /** 虚拟内容层：坐标系原点，也是鼠标按下事件的挂载点。 */
  contentRef: RefObject<HTMLElement | null>;
  /**
   * 预计算矩形模式（流体布局）：直接对这些矩形做相交命中，能覆盖被虚拟化的卡片。
   * 传入后 columns/cardHeight/rowCount/idAt 等网格参数全部忽略。
   */
  rects?: readonly MarqueeItemRect[];
  /** 在 mousedown 时即时测量矩形；适合非虚拟化的动态布局（如标签 chip），优先级高于 rects。 */
  measureRects?: () => readonly MarqueeItemRect[];
  /** 允许在这些交互元素上按下并启动框选（如 `<button data-tag-chip>`）。 */
  allowStartSelector?: string;
  /** 规则网格模式参数（旧网格用）。 */
  columns?: number;
  cardHeight?: number;
  gap?: number;
  contentWidth?: number;
  rowCount?: number;
  /** 按「行优先」的内容索引取素材 id；返回 undefined 表示该格没有素材。 */
  idAt?: (index: number) => string | undefined;
  /** 当前已选中的集合；框选按住 Ctrl/Shift 时用来算并集。 */
  baseSelection: ReadonlySet<string>;
  /** 框选结束（移动超过阈值）。additive 表示按住了 Ctrl/Cmd/Shift。 */
  onSelect: (ids: string[], additive: boolean) => void;
  /** 在空白处单击（未发生拖动）。 */
  onTapEmpty?: () => void;
}

export interface MarqueeResult {
  /** 正在拖拽的选框；未拖拽时为 null。 */
  marquee: MarqueeRect | null;
  /** 框选过程中命中的 id（已按 additive 并入已选），用于实时高亮。 */
  previewIds: ReadonlySet<string>;
  /** 绑到虚拟内容层上的 mousedown。 */
  onMouseDown: (event: ReactMouseEvent) => void;
}

/** 位移小于这个值视为「点击空白」而不是框选，避免误触发。 */
const DRAG_THRESHOLD = 4;
/** 距离滚动容器上下边缘多少像素内开始自动滚动。 */
const EDGE = 32;
/** 自动滚动单帧最大位移。 */
const MAX_SCROLL_SPEED = 18;
const EMPTY: ReadonlySet<string> = new Set();

const overlaps = (a: MarqueeRect, b: MarqueeRect): boolean =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/**
 * 素材框选。两种命中模式：
 * 1. rects 模式——对预计算矩形做几何相交（流体布局，覆盖被虚拟化隐藏的卡片）；
 * 2. 规则网格模式——用列数/行高/间距反推覆盖的行列再映射 id（兼容旧网格）。
 *
 * 都不用 DOM 命中，屏幕外/虚拟化的卡片也能选中。手势只在空白处按下时启动，
 * 卡片上按下继续走原有的点选 / 拖到虚拟夹。
 */
export function useMarqueeSelection(options: MarqueeOptions): MarqueeResult {
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [previewIds, setPreviewIds] = useState<ReadonlySet<string>>(EMPTY);

  const optionsRef = useRef(options);
  const startRef = useRef({ x: 0, y: 0 });
  const pointerRef = useRef({ clientX: 0, clientY: 0 });
  /** 是否已越过拖动阈值（决定 mouseup 是「框选」还是「点空白」）。 */
  const activeRef = useRef(false);
  const additiveRef = useRef(false);
  const hitRef = useRef<string[]>([]);
  /** 命中结果的指纹，避免每帧无变化时重建 Set。 */
  const hitKeyRef = useRef("");
  /** 本次拖拽开始时测量好的矩形快照。 */
  const measuredRectsRef = useRef<readonly MarqueeItemRect[] | null>(null);
  /** 本次按下是否落在允许框选的交互元素上（此时不触发「点空白」）。 */
  const startedOnAllowedRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  /** 当前挂在 window 上的监听器。存在 ref 里，避免 handler 引用自身。 */
  const listenersRef = useRef<{
    move: ((event: MouseEvent) => void) | null;
    up: (() => void) | null;
  }>({ move: null, up: null });

  // 事件处理器挂一次，值统一从 ref 读，避免每帧重绑监听。
  useEffect(() => {
    optionsRef.current = options;
  });

  /** 按几何计算选框覆盖到的素材 id。 */
  const computeHit = useCallback((rect: MarqueeRect): string[] => {
    const opts = optionsRef.current;

    // 模式 1：预计算矩形（或本次按下时即时测量的矩形）。
    const rects = measuredRectsRef.current ?? opts.rects;
    if (rects) {
      const ids: string[] = [];
      for (const item of rects) {
        if (overlaps(rect, item)) {
          ids.push(item.id);
        }
      }
      return ids;
    }

    // 模式 2：规则网格。
    const { columns, cardHeight, gap = 0, contentWidth, rowCount, idAt } = opts;
    if (!columns || !cardHeight || !contentWidth || !rowCount || !idAt || columns <= 0 || cardHeight <= 0) {
      return [];
    }
    const colWidth = (contentWidth - gap * (columns - 1)) / columns;
    const colStep = colWidth + gap;
    const rowStep = cardHeight + gap;
    if (colWidth <= 0 || rowStep <= 0) {
      return [];
    }

    const ids: string[] = [];
    const rowFrom = Math.max(0, Math.floor(rect.y / rowStep));
    const rowTo = Math.min(rowCount - 1, Math.floor((rect.y + rect.height) / rowStep));
    const colFrom = Math.max(0, Math.floor(rect.x / colStep));
    const colTo = Math.min(columns - 1, Math.floor((rect.x + rect.width) / colStep));

    for (let row = rowFrom; row <= rowTo; row += 1) {
      const top = row * rowStep;
      if (top >= rect.y + rect.height || top + cardHeight <= rect.y) {
        continue;
      }
      for (let col = colFrom; col <= colTo; col += 1) {
        const left = col * colStep;
        if (left >= rect.x + rect.width || left + colWidth <= rect.x) {
          continue;
        }
        const id = idAt(row * columns + col);
        if (id) {
          ids.push(id);
        }
      }
    }
    return ids;
  }, []);

  /** 按当前指针位置重算矩形与命中。 */
  const update = useCallback(() => {
    const content = optionsRef.current.contentRef.current;
    if (!content) {
      return;
    }
    const origin = content.getBoundingClientRect();
    const pointer = pointerRef.current;
    const start = startRef.current;
    const currentX = pointer.clientX - origin.left;
    const currentY = pointer.clientY - origin.top;
    const rect: MarqueeRect = {
      x: Math.min(start.x, currentX),
      y: Math.min(start.y, currentY),
      width: Math.abs(currentX - start.x),
      height: Math.abs(currentY - start.y),
    };
    setMarquee(rect);

    const hits = computeHit(rect);
    const key = hits.join(",");
    if (key === hitKeyRef.current) {
      return;
    }
    hitKeyRef.current = key;
    hitRef.current = hits;
    const base = optionsRef.current.baseSelection;
    setPreviewIds(
      additiveRef.current && base.size > 0 ? new Set([...base, ...hits]) : new Set(hits),
    );
  }, [computeHit]);

  const stopAutoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  /** 指针贴近上下边缘时持续滚动，并在滚动后重算命中（拖动出视口也能继续选）。 */
  const autoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      return;
    }
    const step = () => {
      const container = optionsRef.current.scrollRef.current;
      const pointer = pointerRef.current;
      if (!container) {
        rafRef.current = null;
        return;
      }
      const box = container.getBoundingClientRect();
      let delta = 0;
      if (pointer.clientY < box.top + EDGE) {
        delta = -MAX_SCROLL_SPEED * Math.min(1, (box.top + EDGE - pointer.clientY) / EDGE);
      } else if (pointer.clientY > box.bottom - EDGE) {
        delta = MAX_SCROLL_SPEED * Math.min(1, (pointer.clientY - (box.bottom - EDGE)) / EDGE);
      }
      if (delta === 0) {
        rafRef.current = null;
        return;
      }
      const before = container.scrollTop;
      container.scrollTop = before + delta;
      if (container.scrollTop === before) {
        // 已经到顶 / 到底，停下来等指针离开边缘。
        rafRef.current = null;
        return;
      }
      update();
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  }, [update]);

  const handleMove = useCallback(
    (event: MouseEvent) => {
      const content = optionsRef.current.contentRef.current;
      if (!content) {
        return;
      }
      pointerRef.current = { clientX: event.clientX, clientY: event.clientY };
      if (!activeRef.current) {
        const origin = content.getBoundingClientRect();
        const currentX = event.clientX - origin.left;
        const currentY = event.clientY - origin.top;
        const start = startRef.current;
        if (
          Math.abs(currentX - start.x) < DRAG_THRESHOLD &&
          Math.abs(currentY - start.y) < DRAG_THRESHOLD
        ) {
          return;
        }
        activeRef.current = true;
      }
      update();
      autoScroll();
    },
    [autoScroll, update],
  );

  const handleUp = useCallback(() => {
    const { move, up } = listenersRef.current;
    if (move) {
      window.removeEventListener("mousemove", move);
    }
    if (up) {
      window.removeEventListener("mouseup", up);
    }
    listenersRef.current = { move: null, up: null };
    stopAutoScroll();

    const wasActive = activeRef.current;
    const hits = hitRef.current;
    const additive = additiveRef.current;

    const startedOnAllowed = startedOnAllowedRef.current;
    activeRef.current = false;
    hitRef.current = [];
    hitKeyRef.current = "";
    measuredRectsRef.current = null;
    startedOnAllowedRef.current = false;
    setMarquee(null);
    setPreviewIds(EMPTY);

    if (!wasActive) {
      if (!startedOnAllowed) {
        optionsRef.current.onTapEmpty?.();
      }
      return;
    }
    optionsRef.current.onSelect(hits, additive);
  }, [stopAutoScroll]);

  const handleDown = useCallback(
    (event: ReactMouseEvent) => {
      if (optionsRef.current.enabled === false) {
        return;
      }
      if (event.button !== 0) {
        return;
      }
      const target = event.target as Element | null;
      const allowStartSelector = optionsRef.current.allowStartSelector;
      const allowed = allowStartSelector ? target?.closest(allowStartSelector) : null;
      // 在卡片 / 交互元素上按下，交给原有逻辑（点选、拖到虚拟夹、右键菜单）；
      // 但显式放行的元素（如标签 chip）可以从自身开始框选。
      if (!allowed && (
        target?.closest("[data-asset-id]") ||
        target?.closest("button,a,input,select,textarea,[role='button'],[role='checkbox']")
      )) {
        return;
      }
      const content = optionsRef.current.contentRef.current;
      if (!content) {
        return;
      }
      measuredRectsRef.current = optionsRef.current.measureRects?.() ?? null;
      startedOnAllowedRef.current = Boolean(allowed);
      event.preventDefault();

      const origin = content.getBoundingClientRect();
      startRef.current = { x: event.clientX - origin.left, y: event.clientY - origin.top };
      pointerRef.current = { clientX: event.clientX, clientY: event.clientY };
      additiveRef.current = event.ctrlKey || event.metaKey || event.shiftKey;
      activeRef.current = false;
      hitRef.current = [];
      hitKeyRef.current = "";

      listenersRef.current = { move: handleMove, up: handleUp };
      window.addEventListener("mousemove", handleMove);
      window.addEventListener("mouseup", handleUp);
    },
    [handleMove, handleUp],
  );

  useEffect(
    () => () => {
      const { move, up } = listenersRef.current;
      if (move) {
        window.removeEventListener("mousemove", move);
      }
      if (up) {
        window.removeEventListener("mouseup", up);
      }
      listenersRef.current = { move: null, up: null };
      stopAutoScroll();
    },
    [stopAutoScroll],
  );

  return { marquee, previewIds, onMouseDown: handleDown };
}
