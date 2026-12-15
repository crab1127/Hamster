import { translate } from "@/i18n";
import { useRef, useState } from "react";
import { formatSize, hostOf } from "./bridge";
import type { IngestState, SniffedItem } from "./types";

export type Measured = (url: string, width: number, height: number) => void;

function Thumb({
  item,
  measured,
}: {
  item: SniffedItem;
  measured: Measured;
}) {
  const [broken, setBroken] = useState(false);
  const unknownSize = item.width == null || item.height == null;
  const showImg = item.kind === "img" && !broken;

  const backfill = (width: number, height: number) => {
    if (width > 0 && height > 0) measured(item.url, width, height);
  };

  return (
    <div className="thumb-wrap">
      {showImg ? (
        <img
          src={item.url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          onLoad={(e) => {
            if (unknownSize) {
              backfill(
                e.currentTarget.naturalWidth,
                e.currentTarget.naturalHeight,
              );
            }
          }}
        />
      ) : item.kind === "video" && unknownSize ? (
        <video
          src={item.url}
          preload="metadata"
          muted
          playsInline
          onLoadedMetadata={(e) => {
            backfill(e.currentTarget.videoWidth, e.currentTarget.videoHeight);
          }}
          onError={() => setBroken(true)}
        />
      ) : (
        <div className="thumb-ph">{item.kind}</div>
      )}

      <div className="chip-row">
        {item.width != null && item.height != null && item.width > 0 && (
          <span className="chip">
            {item.width}×{item.height}
          </span>
        )}
        {formatSize(item.size) ? (
          <span className="chip">{formatSize(item.size)}</span>
        ) : null}
      </div>
    </div>
  );
}

function StatusBadge({ state }: { state: IngestState }) {
  if (state.phase === "idle") return null;
  const text =
    state.phase === "running"
      ? translate("导入中…")
      : state.phase === "done"
        ? translate("已入库")
        : translate("失败");
  return (
    <span
      className={`badge-status ${state.phase}`}
      title={state.message || text}
    >
      {text}
    </span>
  );
}

interface MediaCardProps {
  item: SniffedItem;
  selected: boolean;
  state: IngestState;
  onToggle: (url: string) => void;
  /** 双击直接入库这一条。 */
  onIngest: (item: SniffedItem) => void;
  measured: Measured;
}

export function MediaCard({
  item,
  selected,
  state,
  onToggle,
  onIngest,
  measured,
}: MediaCardProps) {
  const streamBlocked = /\.(m3u8|mpd|m4s|ts)(\?|$)/i.test(item.url);
  const lastClick = useRef(0);
  const phase = state.phase;

  return (
    <li className={`card${selected ? " selected" : ""}`}>
      <button
        type="button"
        className="card-btn"
        disabled={streamBlocked || phase === "running"}
        onClick={() => {
          if (streamBlocked) return;
          const now = Date.now();
          // 双击：直接入库；单击：勾选。
          if (now - lastClick.current < 350) {
            lastClick.current = 0;
            if (phase !== "done") onIngest(item);
            return;
          }
          lastClick.current = now;
          onToggle(item.url);
        }}
        aria-pressed={selected}
        title={
          streamBlocked
            ? translate("流媒体分片请走「解析」")
            : state.message || translate("单击选择，双击入库")
        }
      >
        <Thumb item={item} measured={measured} />
        <span className="check" aria-hidden="true">
          ✓
        </span>
        <div className="card-meta">
          <div className="name" title={item.url}>
            {item.name}
          </div>
          <div className="sub">
            <span className="host" title={item.url}>
              {hostOf(item.url)}
            </span>
            <StatusBadge state={state} />
          </div>
          {phase === "error" && state.message ? (
            <p className="err-msg" title={state.message}>
              {state.message}
            </p>
          ) : null}
        </div>
      </button>
    </li>
  );
}
