export type SniffKind = "img" | "video" | "audio" | "other";

export interface SniffedItem {
  url: string;
  kind: SniffKind;
  name: string;
  size: number;
  pageUrl: string;
}

export type IngestStatus = "idle" | "running" | "done" | "error";

export interface ProbeFormatView {
  format_id: string;
  selector: string;
  label: string;
  height?: number | null;
  filesize?: number | null;
  vcodec?: string | null;
}

export interface ProbeResultView {
  kind: string;
  route: "import" | "collect" | string;
  url: string;
  canonical_url: string;
  title: string;
  uploader?: string | null;
  duration_ms?: number | null;
  thumbnail_url?: string | null;
  provider?: string | null;
  formats: ProbeFormatView[];
}

export type ProbeEntryState = "pending" | "ok" | "error";

export interface ProbeEntry {
  url: string;
  state: ProbeEntryState;
  result: ProbeResultView | null;
  error: string | null;
  selector: string;
}

declare global {
  interface Window {
    __HDM_MOUNT_SNIFF_OVERLAY__?: (label: string) => void;
    __HDM_SNIFF_OVERLAY_MOUNTED__?: boolean;
    __HDM_SNIFF_INGEST_RESULT__?: (payload: {
      url: string;
      ok: boolean;
      message?: string;
    }) => void;
    __HDM_SNIFF_PROBE_RESULT__?: (payload: {
      url: string;
      ok: boolean;
      message?: string;
      result?: ProbeResultView | null;
    }) => void;
    __HDM_TOOL_RESULT__?: (payload: { ok: boolean; message?: string }) => void;
    __HDM_CAPTURE_RPC__?: (msg: {
      id: string;
      op: string;
      args?: unknown;
    }) => void;
    __TAURI__?: {
      event?: {
        emit: (name: string, payload?: unknown) => void;
        listen: (
          name: string,
          handler: (event: { payload: unknown }) => void,
        ) => Promise<() => void>;
      };
    };
  }
}

export {};
