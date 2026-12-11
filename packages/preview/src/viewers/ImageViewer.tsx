import { useRef, useState } from "react";

interface ImageViewerProps {
  src: string;
  alt: string;
  /** 相对「适应窗口」的倍率；1 = 刚好铺满可视区。 */
  zoom: number;
  /** 顺时针旋转角度（0/90/180/270）。 */
  rotation: number;
  pan: { x: number; y: number };
  onPanChange: (pan: { x: number; y: number }) => void;
  /** 报告原图尺寸与当前布局宽度，供「1:1」换算。 */
  onReady: (natural: { width: number; height: number }, renderedWidth: number) => void;
  onError: () => void;
}

/**
 * 图片预览：`object-contain` 负责「适应窗口」，外层 `scale` 负责放大。
 *
 * 用 transform 而不是改 `width`：transform 不参与布局，放大时不会把
 * 滚动条/容器尺寸带着一起抖；代价是要自己实现拖拽平移。
 */
export function ImageViewer({
  src,
  alt,
  zoom,
  rotation,
  pan,
  onPanChange,
  onReady,
  onError,
}: ImageViewerProps) {
  const dragRef = useRef<{ pointerX: number; pointerY: number; originX: number; originY: number } | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);

  return (
    <div
      className="relative h-full w-full overflow-hidden select-none"
      style={{ cursor: zoom > 1 ? (dragging ? "grabbing" : "grab") : "default" }}
      onPointerDown={(event) => {
        if (zoom <= 1 || event.button !== 0) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = {
          pointerX: event.clientX,
          pointerY: event.clientY,
          originX: pan.x,
          originY: pan.y,
        };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag) {
          return;
        }
        onPanChange({
          x: drag.originX + (event.clientX - drag.pointerX),
          y: drag.originY + (event.clientY - drag.pointerY),
        });
      }}
      onPointerUp={() => {
        dragRef.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setDragging(false);
      }}
    >
      <div
        className="flex h-full w-full items-center justify-center"
        style={{
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom}) rotate(${rotation}deg)`,
          transition: dragging ? "none" : "transform 160ms ease-out",
        }}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="max-h-full max-w-full object-contain"
          onLoad={(event) => {
            const image = event.currentTarget;
            onReady(
              { width: image.naturalWidth, height: image.naturalHeight },
              image.clientWidth / zoom || image.clientWidth,
            );
          }}
          onError={onError}
        />
      </div>
    </div>
  );
}
