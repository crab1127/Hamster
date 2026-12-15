import { translate } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Film, Music } from "lucide-react";

import { assetsApi } from "@/api/assets";
import type { AssetDTO, SubtitleSegmentDTO } from "@/api/types";

const VIDEO_EXTENSIONS = [
  "mp4",
  "webm",
  "mkv",
  "mov",
  "avi",
  "m4v",
  "flv",
  "3gp",
  "ogv",
  "wmv",
  "mpg",
  "mpeg",
  "m2ts",
  "mts",
  "f4v",
];
const AUDIO_EXTENSIONS = [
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
  "weba",
  "oga",
];

/** 字幕语言优先级，与服务端 `LANG_PRIORITY` 保持一致。 */
const LANG_PRIORITY = ["zh-Hans", "zh-CN", "zh", "zh-Hant", "en"];

/** 一次 seek 请求：`token` 保证「重复点同一条命中」也能再次触发。 */
export interface SeekRequest {
  assetId: string;
  ms: number;
  token: number;
}

interface AssetPlayerProps {
  asset: AssetDTO;
  baseUrl: string;
  /** 非空时尝试把播放位置移到 `ms`（等元数据就绪后生效）。 */
  seek?: SeekRequest | null;
}

function pickLang(langs: string[]): string | undefined {
  for (const preferred of LANG_PRIORITY) {
    const exact = langs.find((lang) => lang.toLowerCase() === preferred.toLowerCase());
    if (exact) {
      return exact;
    }
    const regional = langs.find((lang) =>
      lang.toLowerCase().startsWith(`${preferred.toLowerCase()}-`),
    );
    if (regional) {
      return regional;
    }
  }
  return langs[0];
}

/** 二分找当前时间对应的字幕片段（片段已按 start_ms 升序）。 */
function cueAt(segments: SubtitleSegmentDTO[], ms: number): SubtitleSegmentDTO | null {
  let low = 0;
  let high = segments.length - 1;
  let found: SubtitleSegmentDTO | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const cue = segments[mid];
    if (cue.start_ms <= ms) {
      found = cue;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (!found || ms > found.end_ms) {
    return null;
  }
  return found;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => value.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * 详情面板里的播放器（迭代 21 / D-066）。
 *
 * 字幕用**自绘浮层**而不是 `<track>`：跨 origin 的 `<track>` 要 `crossorigin` +
 * 服务端 CORS 配合，而且没法高亮检索命中的词、也没法点某行跳转。
 */
export function AssetPlayer({ asset, baseUrl, seek }: AssetPlayerProps) {
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const [positionMs, setPositionMs] = useState(0);
  const [failed, setFailed] = useState(false);

  const extension = (asset.extension ?? "").toLowerCase();
  const isVideo = asset.mime_type?.startsWith("video/") || VIDEO_EXTENSIONS.includes(extension);
  const isAudio = asset.mime_type?.startsWith("audio/") || AUDIO_EXTENSIONS.includes(extension);
  const src = assetsApi.contentUrl(baseUrl, asset.id);

  const tracks = useQuery({
    queryKey: ["subtitles", asset.id],
    queryFn: () => assetsApi.subtitles(asset.id),
    enabled: Boolean(asset.id),
  });

  const lang = useMemo(() => pickLang((tracks.data ?? []).map((track) => track.lang)), [tracks.data]);

  const segments = useQuery({
    queryKey: ["subtitles", asset.id, lang],
    queryFn: () => assetsApi.subtitleSegments(asset.id, lang as string),
    enabled: Boolean(lang),
  });

  const cues = segments.data?.segments ?? [];
  const currentCue = cueAt(cues, positionMs);

  // 换素材时重置播放进度，避免沿用上一条的时间轴
  const [loadedId, setLoadedId] = useState(asset.id);
  if (loadedId !== asset.id) {
    setLoadedId(asset.id);
    setPositionMs(0);
    setFailed(false);
  }

  // seek 必须在元数据就绪后设置，否则 `currentTime` 会被浏览器静默丢弃
  useEffect(() => {
    if (!seek || seek.assetId !== asset.id) {
      return;
    }
    const element = mediaRef.current;
    if (!element) {
      return;
    }
    const apply = () => {
      element.currentTime = seek.ms / 1000;
      setPositionMs(seek.ms);
    };
    if (element.readyState >= 1) {
      apply();
      return;
    }
    element.addEventListener("loadedmetadata", apply, { once: true });
    return () => element.removeEventListener("loadedmetadata", apply);
  }, [asset.id, seek]);

  if (failed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 text-muted-foreground">
        <Film className="size-6" aria-hidden />
        <span className="text-[11px]">{translate("文件打不开，可能已被移动或删除")}</span>
      </div>
    );
  }

  if (!isVideo && !isAudio) {
    return null;
  }

  return (
    <div className="flex h-full w-full flex-col bg-black">
      <div className="relative min-h-0 flex-1">
        {isVideo ? (
          <video
            ref={mediaRef as React.RefObject<HTMLVideoElement>}
            src={src}
            controls
            preload="metadata"
            playsInline
            className="h-full w-full bg-black object-contain"
            onTimeUpdate={(event) => setPositionMs(event.currentTarget.currentTime * 1000)}
            onError={() => setFailed(true)}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 bg-muted">
            <Music className="size-8 text-muted-foreground" aria-hidden />
            <audio
              ref={mediaRef as React.RefObject<HTMLAudioElement>}
              src={src}
              controls
              preload="metadata"
              className="w-[85%]"
              onTimeUpdate={(event) => setPositionMs(event.currentTarget.currentTime * 1000)}
              onError={() => setFailed(true)}
            />
          </div>
        )}

        {isVideo && currentCue && (
          <div className="pointer-events-none absolute inset-x-2 bottom-12 flex justify-center">
            <span className="max-w-full rounded bg-black/70 px-2 py-1 text-center text-xs leading-snug text-white">
              {currentCue.text}
            </span>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-background px-3 py-1 text-[11px] text-muted-foreground">
        <span>{formatClock(positionMs)}</span>
        <button
          type="button"
          data-testid="asset-player-seek-info"
          className="truncate tabular-nums"
          title={translate("点击可复制当前时间")}
          onClick={() => void navigator.clipboard?.writeText(formatClock(positionMs))}
        >
          {cues.length > 0
            ? translate("字幕 {{p0}} · {{p1}} 条", { p0: lang ?? "", p1: cues.length })
            : tracks.isSuccess
              ? translate("无字幕")
              : ""}
        </button>
        <span>{asset.duration_ms ? formatClock(asset.duration_ms) : ""}</span>
      </div>
    </div>
  );
}
