import type { PreviewAsset } from "@hdm/preview";
import { assetsApi } from "@/api/assets";
import type { AssetDTO } from "@/api/types";

/**
 * `AssetDTO` → 预览器契约。
 *
 * 包不认识 `AssetDTO`，这一层负责把「接口长什么样」翻译成「预览器要什么」：
 * 链接素材没有文件字节（`/content` 会 415），所以 `url` 留空，原网址走 `externalUrl`。
 */
export function toPreviewAsset(asset: AssetDTO, baseUrl: string): PreviewAsset {
  const kind = asset.kind ?? "file";
  return {
    id: asset.id,
    fileName: asset.file_name,
    url: kind === "file" ? assetsApi.contentUrl(baseUrl, asset.id) : "",
    externalUrl: kind === "link" ? asset.file_path : undefined,
    extension: asset.extension,
    mimeType: asset.mime_type,
    size: asset.file_size,
    kind,
    content: asset.content,
    description: asset.description,
  };
}
