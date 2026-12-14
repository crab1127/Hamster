//! 通用「流体网格」布局计算：输入宽高比，输出每张卡片的绝对定位矩形。
//! 纯函数、泛型，不依赖任何业务类型；两种布局的卡片位置都可预先算出，
//! 因此虚拟化只需按 scrollTop 裁剪矩形，不必等图片加载、也不会布局抖动。

export interface LayoutRect<T> {
  item: T;
  /** 原始 items 下标（排序后仍指回原数组）。 */
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutResult<T> {
  /** 按 (y, x) 排序，方便上层做可见范围裁剪与框选命中。 */
  rects: LayoutRect<T>[];
  totalHeight: number;
}

export interface LayoutCommonOptions<T> {
  /** 每张卡片的宽高比 width / height。非正/非有限值按 1.5 处理。 */
  aspectOf: (item: T) => number;
  gap: number;
  minAspect: number;
  maxAspect: number;
  /** 图片区之外附加的固定高度（如文字区）。Justified 会加进行高，Masonry 加进卡片高。 */
  extraHeight: number;
}

export interface JustifiedOptions<T> extends LayoutCommonOptions<T> {
  containerWidth: number;
  targetRowHeight: number;
}

export interface MasonryOptions<T> extends LayoutCommonOptions<T> {
  containerWidth: number;
  columnWidth: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

function safeAspect<T>(item: T, options: LayoutCommonOptions<T>): number {
  const raw = options.aspectOf(item);
  const value = Number.isFinite(raw) && raw > 0 ? raw : 1.5;
  return clamp(value, options.minAspect, options.maxAspect);
}

/**
 * 行高浮动、宽度自适应（Bing / Flickr 风格）。
 *
 * 逐项加入当前行，加入后若「按目标行高计算的行宽」超过容器宽度则闭合该行；
 * 闭合时反推行高使整行恰好填满容器（最后一行不拉伸，保持目标高度并居左留白）。
 * 行高被 clamp 在 [0.6H, 1.35H]，防止一张超宽图把整行撑爆。
 */
export function computeJustifiedLayout<T>(
  items: readonly T[],
  options: JustifiedOptions<T>,
): LayoutResult<T> {
  const { containerWidth: width, targetRowHeight: target, gap, extraHeight } = options;
  const rects: LayoutRect<T>[] = [];
  if (width <= 0 || items.length === 0) {
    return { rects, totalHeight: 0 };
  }

  const minRowHeight = target * 0.6;
  const maxRowHeight = target * 1.35;
  type Cell = { item: T; index: number; aspect: number };
  let line: Cell[] = [];
  let lineAspect = 0;
  let y = 0;

  const flush = (isLast: boolean) => {
    if (line.length === 0) {
      return;
    }
    const count = line.length;
    const desired = (width - gap * (count - 1)) / lineAspect;
    const rowHeight = isLast
      ? Math.min(target, maxRowHeight)
      : clamp(desired, minRowHeight, maxRowHeight);
    let x = 0;
    for (const cell of line) {
      const cardWidth = rowHeight * cell.aspect;
      rects.push({
        item: cell.item,
        index: cell.index,
        x,
        y,
        width: cardWidth,
        height: rowHeight + extraHeight,
      });
      x += cardWidth + gap;
    }
    y += rowHeight + extraHeight + gap;
    line = [];
    lineAspect = 0;
  };

  items.forEach((item, index) => {
    const aspect = safeAspect(item, options);
    if (line.length > 0 && (lineAspect + aspect) * target + gap * line.length > width) {
      flush(false);
    }
    line.push({ item, index, aspect });
    lineAspect += aspect;
  });
  flush(true);

  rects.sort((a, b) => a.y - b.y || a.x - b.x);
  return { rects, totalHeight: Math.max(0, y - gap) };
}

/**
 * 瀑布流：列宽固定，卡片高度 = 列宽 / 宽高比，逐张放进当前最矮的列。
 * 返回矩形同样按 y 排序；同 y 时按 x，便于稳定裁剪。
 */
export function computeMasonryLayout<T>(
  items: readonly T[],
  options: MasonryOptions<T>,
): LayoutResult<T> {
  const { containerWidth: width, gap, columnWidth, extraHeight } = options;
  const rects: LayoutRect<T>[] = [];
  if (width <= 0 || items.length === 0) {
    return { rects, totalHeight: 0 };
  }

  const columns = Math.max(1, Math.floor((width + gap) / (columnWidth + gap)));
  const colWidth = (width - gap * (columns - 1)) / columns;
  const heights = new Array<number>(columns).fill(0);

  items.forEach((item, index) => {
    let column = 0;
    for (let c = 1; c < columns; c += 1) {
      if (heights[c] < heights[column]) {
        column = c;
      }
    }
    const aspect = safeAspect(item, options);
    const imageHeight = colWidth / aspect;
    rects.push({
      item,
      index,
      x: column * (colWidth + gap),
      y: heights[column],
      width: colWidth,
      height: imageHeight + extraHeight,
    });
    heights[column] += imageHeight + extraHeight + gap;
  });

  rects.sort((a, b) => a.y - b.y || a.x - b.x);
  return { rects, totalHeight: Math.max(0, Math.max(...heights, 0) - gap) };
}
