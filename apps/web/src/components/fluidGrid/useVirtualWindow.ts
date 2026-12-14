//! 虚拟化窗口：跟踪滚动位置与容器尺寸，供上层按矩形 y 裁剪可见卡片。
//! 滚动用 rAF 合帧，避免每帧多次 setState；尺寸用 ResizeObserver，
//! 与现有 AssetGrid 一致——滚动容器必须常挂载，否则宽度测不到。

import { useLayoutEffect, useState, type RefObject } from "react";

export interface VirtualWindow {
  scrollTop: number;
  viewportHeight: number;
  containerWidth: number;
}

export function useVirtualWindow(scrollRef: RefObject<HTMLDivElement | null>): VirtualWindow {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);

  // 用 useLayoutEffect：在浏览器绘制前同步测好宽度，首帧就是正确布局，
  // 避免「先 0 宽度空布局 → 再重排」的可见抖动（切视图进入流体模式时尤其明显）。
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }

    let frame: number | null = null;
    const readScroll = () => {
      setScrollTop(element.scrollTop);
      frame = null;
    };
    const onScroll = () => {
      if (frame === null) {
        frame = requestAnimationFrame(readScroll);
      }
    };

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      setViewportHeight(element.clientHeight);
      // contentRect 是内容盒宽度（不含 padding），布局按它算才能让最右卡片贴合容器。
      setContainerWidth(entry?.contentRect.width ?? element.clientWidth);
      setScrollTop(element.scrollTop);
    });
    observer.observe(element);
    element.addEventListener("scroll", onScroll, { passive: true });
    setViewportHeight(element.clientHeight);
    setContainerWidth(element.clientWidth);
    setScrollTop(element.scrollTop);

    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", onScroll);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [scrollRef]);

  return { scrollTop, viewportHeight, containerWidth };
}
