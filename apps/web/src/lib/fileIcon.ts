import type { AssetDTO } from "@/api/types";
import {
  EXTENSION_ICONS,
  FILE_ICON_ALIASES,
  FILE_ICON_NAMES,
} from "./fileIconMap.generated";

/** public 下的图标根路径；Vite 原样拷贝，不进 bundle。 */
export const FILE_ICON_BASE = "/file-icon/mimetypes/";
/** 查不到时的兜底图标，图标包里一定有。 */
export const GENERIC_FILE_ICON = "application-x-generic";

type IconSource = Pick<AssetDTO, "extension" | "mime_type">;

/**
 * 决定用哪张图标：扩展名 → MIME 直转 → MIME 别名 → 通用图标。
 *
 * 扩展名放第一位是有意的：迭代 35 之后未知格式也能入库，服务端 `guess_mime`
 * 对它们返回 null；而已知格式的服务端 MIME 与 freedesktop 命名不完全一致
 * （`audio/wav` 对应的是 `audio-vnd.wave`），手工维护的扩展名表更可靠。
 */
export function resolveFileIconName({ extension, mime_type: mime }: IconSource): string {
  const ext = extension?.trim().toLowerCase().replace(/^\./, "");
  if (ext) {
    const byExtension = EXTENSION_ICONS[ext];
    if (byExtension) {
      return byExtension;
    }
  }

  if (mime) {
    const raw = mime.split(";")[0].trim().toLowerCase().replace("/", "-");
    if (FILE_ICON_NAMES.has(raw)) {
      return raw;
    }
    const byAlias = FILE_ICON_ALIASES[raw];
    if (byAlias) {
      return byAlias;
    }
  }

  return GENERIC_FILE_ICON;
}

export function fileIconUrl(asset: IconSource): string {
  return `${FILE_ICON_BASE}${resolveFileIconName(asset)}.svg`;
}

export function genericFileIconUrl(): string {
  return `${FILE_ICON_BASE}${GENERIC_FILE_ICON}.svg`;
}
