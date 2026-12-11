import { Music } from "lucide-react";

/** 视频：直接交给内核解码，能播到这里说明已经过 `canPlayType` 探测。 */
export function VideoViewer({ src }: { src: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-black">
      <video
        src={src}
        controls
        playsInline
        preload="metadata"
        className="max-h-full max-w-full"
      />
    </div>
  );
}

/** 音频：没有画面，居中放一张卡片 + 原生控件。 */
export function AudioViewer({ src, fileName }: { src: string; fileName: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center px-8">
      <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-white/10 bg-white/5 p-8">
        <Music className="size-10 text-white/50" aria-hidden />
        <p className="max-w-full truncate text-sm text-white/80" title={fileName}>
          {fileName}
        </p>
        <audio src={src} controls preload="metadata" className="w-full" />
      </div>
    </div>
  );
}
