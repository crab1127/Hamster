import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Captions, Film } from "lucide-react";

import { assetsApi } from "@/api/assets";
import { Button } from "@hdm/ui/components/button";
import { describeError } from "@/lib/errors";

interface SubtitleHitsProps {
  /** 与主搜索框共用的关键词。 */
  query: string;
  /** 点击命中：打开该素材详情并跳到 `startMs`。 */
  onPick: (assetId: string, startMs: number) => void;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => value.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

const SUBTITLE_MODES = [
  { value: false, label: "字面" },
  { value: true, label: "语义" },
] as const;

function matcherLabel(matcher: string): string {
  if (matcher === "semantic") return "语义相似度";
  if (matcher === "trigram") return "精确片段";
  return "逐行匹配";
}

/**
 * 字幕命中区（迭代 21 字面 / 迭代 22 语义，D-066 / D-069）。
 *
 * 与素材网格并列显示：网格是「哪些素材相关」，这里是「哪句话在第几秒」。
 * 点一条就打开素材并 seek，这是「按台词找片」的核心交互。
 * `semantic` 只影响字幕检索，不改 URL：主搜索框的「语义」是另一条独立链路。
 */
export function SubtitleHits({ query, onPick }: SubtitleHitsProps) {
  // 输入过程中不必每个字符都发请求；useDeferredValue 让它跟着渲染让路，且不改 URL 状态。
  const deferred = useDeferredValue(query.trim());
  const [semantic, setSemantic] = useState(false);
  const enabled = deferred.length > 0;

  const hits = useQuery({
    queryKey: ["subtitles", "search", deferred, semantic],
    queryFn: ({ signal }) =>
      assetsApi.searchSubtitles({ query: deferred, semantic, limit: 20 }, signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  });

  const items = hits.data?.items ?? [];
  const assetCount = new Set(items.map((item) => item.asset_id)).size;

  if (!enabled) {
    return null;
  }

  const errorText = hits.error && !hits.data ? describeError(hits.error) : null;
  const needsTextModel = semantic && errorText?.includes("MODEL_NOT_READY") === true;

  return (
    <div
      data-testid="subtitle-hits"
      className="shrink-0 border-b border-border bg-muted/30 px-4 py-2"
    >
      <div className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
        <Captions className="size-3.5" aria-hidden />
        <span>
          台词命中{" "}
          <span className="font-medium text-foreground">{hits.data?.total ?? 0}</span> 条
          {assetCount > 0 ? ` · ${assetCount} 个素材` : ""}
          {hits.data?.matcher ? ` · ${matcherLabel(hits.data.matcher)}` : ""}
        </span>
        <div className="flex shrink-0 border border-input" role="group" aria-label="字幕检索模式">
          {SUBTITLE_MODES.map((option) => (
            <button
              key={option.label}
              type="button"
              data-testid={`subtitle-mode-${option.value ? "semantic" : "literal"}`}
              aria-pressed={semantic === option.value}
              title={
                option.value
                  ? "按意思搜：用字幕窗口向量匹配（需已启用 bge-small-zh）"
                  : "按字面搜：trigram / 逐行匹配"
              }
              onClick={() => setSemantic(option.value)}
              className={`flex h-5 items-center px-1.5 text-[11px] ${
                semantic === option.value
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        {hits.isFetching && <span>查询中…</span>}
        {errorText && (
          <span className="min-w-0 flex-1 truncate text-destructive">
            {needsTextModel ? "语义检索需要先到设置页启用 bge-small-zh 文本模型" : errorText}
            <Button
              variant="ghost"
              size="sm"
              className="ml-1 h-5 px-1 text-[11px]"
              onClick={() => void hits.refetch()}
            >
              重试
            </Button>
          </span>
        )}
      </div>

      {items.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">
          {hits.isSuccess
            ? semantic
              ? "没有语义相近的台词。可能这批素材还没有字幕，或窗口向量尚未生成（转写/拉取字幕后会自动编码）。"
              : "没有台词命中。两字词会走逐行匹配，可能稍慢；试试切到「语义」按意思搜。"
            : ""}
        </p>
      ) : (
        <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
          {items.map((item, index) => (
            <li key={`${item.asset_id}-${item.start_ms}-${index}`}>
              <button
                type="button"
                data-testid={`subtitle-hit-${index}`}
                onClick={() => onPick(item.asset_id, item.start_ms)}
                className="flex w-full items-start gap-2 px-1 py-0.5 text-left text-xs hover:bg-accent"
              >
                <span className="w-12 shrink-0 tabular-nums text-muted-foreground">
                  {formatClock(item.start_ms)}
                </span>
                <span className="min-w-0 flex-1">
                  {item.context_before ? (
                    <span className="text-muted-foreground">
                      …{item.context_before.slice(-10)}&nbsp;
                    </span>
                  ) : null}
                  <span className="font-medium">{item.text}</span>
                  {item.context_after ? (
                    <span className="text-muted-foreground">
                      &nbsp;{item.context_after.slice(0, 10)}…
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                  {item.score !== undefined && (
                    <span
                      data-testid={`subtitle-hit-score-${index}`}
                      className="tabular-nums"
                      title="与查询的余弦相似度"
                    >
                      {item.score.toFixed(3)}
                    </span>
                  )}
                  <Film className="size-3" aria-hidden />
                  <span className="max-w-[160px] truncate">{item.file_name}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
