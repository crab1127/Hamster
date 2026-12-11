import type { AssetDTO } from "@/api/types";
import { fileIconUrl, genericFileIconUrl } from "@/lib/fileIcon";

interface FileIconProps {
  asset: Pick<AssetDTO, "extension" | "mime_type">;
  /** 用 Tailwind 尺寸类控制；SVG 自带 viewBox，会等比缩放。 */
  className?: string;
}

/**
 * 没有缩略图的素材按文件类型显示图标。
 *
 * 刻意不用 state：加载失败时直接改 DOM 的 src，靠 key 随 URL 变化重挂，
 * 这样详情抽屉切换到另一素材时会重新尝试对应图标，而不是卡在兜底图上。
 */
export function FileIcon({ asset, className = "size-8" }: FileIconProps) {
  const url = fileIconUrl(asset);
  const fallback = genericFileIconUrl();

  return (
    <img
      key={url}
      src={url}
      alt=""
      aria-hidden
      draggable={false}
      className={`object-contain ${className}`}
      onError={(event) => {
        const image = event.currentTarget;
        if (!image.src.endsWith(fallback)) {
          image.src = fallback;
        }
      }}
    />
  );
}
