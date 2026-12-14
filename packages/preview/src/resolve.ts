import type { PreviewAsset, PreviewDescriptor, PreviewKind } from "./types";

/**
 * 格式判定的**唯一事实源**。
 *
 * 之前这套判断散在 `AssetPlayer`（可播性）和 `AssetDetailDrawer`（preview 分支）两处，
 * 两份清单已经开始漂移。现在收敛到这里，两个地方都调它。
 */

const IMAGE_EXT = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "bmp",
  "gif",
  "tif",
  "tiff",
  "svg",
  "avif",
  "heic",
  "heif",
  "ico",
  "tga",
  "dds",
  "hdr",
  "exr",
  "qoi",
]);

const VIDEO_EXT = new Set([
  "mp4",
  "m4v",
  "mov",
  "mkv",
  "avi",
  "webm",
  "flv",
  "ts",
  "wmv",
  "mpg",
  "mpeg",
  "3gp",
  "ogv",
  "asf",
  "m2ts",
  "mts",
  "vob",
  "f4v",
]);

const AUDIO_EXT = new Set([
  "mp3",
  "wav",
  "flac",
  "aac",
  "m4a",
  "ogg",
  "opus",
  "wma",
  "aiff",
  "aif",
  "ac3",
  "weba",
  "oga",
  "mid",
  "midi",
]);

/** 浏览器里能解的容器/编码（用于 `canPlayType` 的 MIME 提示，也用于无 DOM 时的回退判断）。 */
const MEDIA_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  flv: "video/x-flv",
  ts: "video/mp2t",
  wmv: "video/x-ms-wmv",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  opus: "audio/ogg",
};

/** 无 DOM（构建期 / 单测）时的兜底：只信这几个容器，其余一律当不能播。 */
const SAFE_PLAYABLE = new Set(["mp4", "m4v", "webm", "mp3", "m4a", "wav", "ogg", "opus"]);

const MARKDOWN_EXT = new Set(["md", "markdown"]);

const TEXT_EXT = new Set([
  "txt",
  "log",
  "json",
  "jsonc",
  "yml",
  "yaml",
  "xml",
  "ini",
  "toml",
  "conf",
  "env",
  "srt",
  "vtt",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "rs",
  "py",
  "go",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "rb",
  "php",
  "swift",
  "sh",
  "bash",
  "ps1",
  "sql",
  "lua",
  "vue",
  "svelte",
]);

const SHEET_EXT = new Set(["xlsx", "xls", "xlsm", "csv", "tsv", "ods"]);

/** 这些格式有专门渲染器，但**只有新版**能解；旧二进制版交给系统程序。 */
const LEGACY_UNSUPPORTED = new Set(["doc", "ppt", "rtf", "pages", "key", "numbers"]);

function extensionOf(asset: PreviewAsset): string {
  const fromField = (asset.extension ?? "").toLowerCase();
  if (fromField) {
    return fromField;
  }
  const match = /\.([^./\\]+)$/.exec(asset.fileName);
  return match ? match[1].toLowerCase() : "";
}

/**
 * 探测浏览器能否解码该容器。
 *
 * `canPlayType` 返回值：`"probably"` > `"maybe"` > `""`（不支持）。
 * 只在 `""` 时判死——`"maybe"` 已经足够（有些内核不给明确答案但实际能播）。
 */
function canPlayMedia(extension: string, mimeType?: string): boolean {
  const mime = mimeType?.includes("/") ? mimeType : MEDIA_MIME[extension];
  if (!mime) {
    return false;
  }
  if (typeof document === "undefined") {
    return SAFE_PLAYABLE.has(extension);
  }
  const element = document.createElement(mime.startsWith("audio/") ? "audio" : "video");
  try {
    return element.canPlayType(mime) !== "";
  } catch {
    return SAFE_PLAYABLE.has(extension);
  }
}

/** 描述一条素材应该用哪个预览器渲染。 */
export function resolvePreview(asset: PreviewAsset): PreviewDescriptor {
  const kind = asset.kind ?? "file";

  if (kind === "link") {
    return { kind: "link", playable: false };
  }
  if (kind === "text") {
    return { kind: "text", playable: false };
  }

  const extension = extensionOf(asset);
  const mime = asset.mimeType?.toLowerCase() ?? "";

  if (IMAGE_EXT.has(extension) || mime.startsWith("image/")) {
    // heic / icon 之类 MIME 对但内核解不了，交给 <img> 的 onError 兜底。
    return { kind: "image", playable: true };
  }

  if (VIDEO_EXT.has(extension) || mime.startsWith("video/")) {
    const playable = canPlayMedia(extension, asset.mimeType);
    return playable
      ? { kind: "video", playable: true }
      : {
          kind: "unsupported",
          playable: false,
          reason: "当前内核不支持这个视频编码，用系统播放器打开",
        };
  }

  if (AUDIO_EXT.has(extension) || mime.startsWith("audio/")) {
    const playable = canPlayMedia(extension, asset.mimeType);
    return playable
      ? { kind: "audio", playable: true }
      : {
          kind: "unsupported",
          playable: false,
          reason: "当前内核不支持这个音频编码，用系统播放器打开",
        };
  }

  if (extension === "pdf" || mime === "application/pdf") {
    return { kind: "pdf", playable: true };
  }
  if (extension === "docx") {
    return { kind: "word", playable: true };
  }
  if (SHEET_EXT.has(extension)) {
    return { kind: "sheet", playable: true };
  }
  if (extension === "pptx") {
    return { kind: "slide", playable: true };
  }
  if (MARKDOWN_EXT.has(extension)) {
    return { kind: "markdown", playable: true };
  }
  if (TEXT_EXT.has(extension) || mime.startsWith("text/")) {
    return { kind: "text", playable: true };
  }

  return {
    kind: "unsupported",
    playable: false,
    reason: LEGACY_UNSUPPORTED.has(extension)
      ? "旧版二进制格式无法在浏览器里渲染，用系统程序打开"
      : "这个格式还没有预览器",
  };
}

/** 只有这些种类需要缩放滑杆。 */
export function wantsZoom(kind: PreviewKind): boolean {
  return kind === "image" || kind === "pdf";
}
