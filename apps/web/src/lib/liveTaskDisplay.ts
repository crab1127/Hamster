import { useEffect, useState } from "react";

/** 直播任务：采集列表看 kind，任务中心看 ffmpeg 引擎。 */
export function isLiveTask(input: {
  kind?: string | null;
  engine?: string | null;
  engine_code?: string | null;
}): boolean {
  return (
    input.kind === "live" ||
    input.engine === "ffmpeg" ||
    input.engine_code === "ffmpeg"
  );
}

export function isLiveRecording(input: {
  kind?: string | null;
  engine?: string | null;
  engine_code?: string | null;
  state?: string | null;
  phase?: string | null;
}): boolean {
  if (!isLiveTask(input)) {
    return false;
  }
  const status = input.phase ?? input.state;
  return status === "preparing" || status === "downloading";
}

/** 录制中每秒刷新一次，让已录时长跟着走。 */
export function useSecondTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

export function formatRecordingDuration(ms?: number): string {
  const totalSeconds = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * 已录时长：录制中优先用 ffmpeg `out_time` 并按上次刷新补秒；
 * 还没有 out_time 时退回 `now - started_at`。
 */
export function liveDurationMs(opts: {
  durationMs?: number | null;
  startedAt?: string | null;
  recording: boolean;
  now: number;
  dataUpdatedAt?: number;
}): number | undefined {
  const recorded =
    opts.durationMs != null && opts.durationMs > 0 ? opts.durationMs : undefined;
  if (!opts.recording) {
    return recorded;
  }
  const started = opts.startedAt ? Date.parse(opts.startedAt) : Number.NaN;
  const fromClock = Number.isFinite(started)
    ? Math.max(0, opts.now - started)
    : undefined;
  let fromFfmpeg: number | undefined;
  if (recorded != null) {
    const base =
      opts.dataUpdatedAt && opts.dataUpdatedAt > 0
        ? opts.dataUpdatedAt
        : opts.now;
    fromFfmpeg = recorded + Math.max(0, opts.now - base);
  }
  if (fromFfmpeg != null && fromClock != null) {
    return Math.max(fromFfmpeg, fromClock);
  }
  return fromFfmpeg ?? fromClock ?? recorded ?? 0;
}
