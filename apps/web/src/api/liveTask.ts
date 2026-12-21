import type {
  CreateTaskRequest,
  ProbeFormatDTO,
  TaskOptions,
  YtdlpContent,
} from "./types";

/** 解析结果是正在播的直播间（排除回放列表）。 */
export function isLiveProbe(content: YtdlpContent): boolean {
  return Boolean(content.is_live && !content.is_playlist);
}

function headerValue(
  headers: Record<string, string> | null | undefined,
  name: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }
  const want = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === want) {
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    }
  }
  return undefined;
}

/** 直播默认优先最后一条 FLV，再退回最后一条带拉流地址的格式。 */
export function defaultLiveSelector(formats: ProbeFormatDTO[]): string {
  const reversed = [...formats].reverse();
  return (
    reversed.find((format) => format.ext === "flv" && format.url)?.selector ??
    reversed.find((format) => format.url)?.selector ??
    formats[0]?.selector ??
    ""
  );
}

export function findLiveFormat(
  formats: ProbeFormatDTO[],
  selector: string,
): ProbeFormatDTO | undefined {
  const wanted = selector.split("+")[0] ?? selector;
  return (
    formats.find((format) => format.selector === selector) ??
    formats.find((format) => format.format_id === wanted)
  );
}

/** 把解析带回的拉流参数填进 live 建任务请求。缺地址时返回 null。 */
export function liveTaskRequest(
  content: YtdlpContent,
  selector: string,
  options: TaskOptions = {},
  referer?: string,
): CreateTaskRequest | null {
  const format = findLiveFormat(content.formats, selector);
  const streamUrl = format?.url?.trim();
  if (!format || !streamUrl) {
    return null;
  }
  const page = content.canonical_url || content.url;
  return {
    kind: "live",
    selection: {
      ...options,
      url: page,
      stream_url: streamUrl,
      protocol: format.protocol ?? undefined,
      ext: format.ext ?? undefined,
      format_id: format.format_id,
      format_note: format.format_note ?? undefined,
      title: content.title || undefined,
      uploader: content.uploader ?? undefined,
      thumbnail_url: content.thumbnail_url ?? undefined,
      provider: content.provider ?? undefined,
      referer:
        options.referer ||
        headerValue(format.http_headers, "Referer") ||
        referer ||
        page,
      user_agent:
        options.user_agent || headerValue(format.http_headers, "User-Agent"),
    },
  };
}
