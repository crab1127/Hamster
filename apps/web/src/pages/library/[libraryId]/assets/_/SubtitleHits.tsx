import { translate } from "@/i18n";
import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Captions, Film } from "lucide-react";

import { searchApi } from "@/api/assets";
import type { SearchRequest } from "@/api/types";
import { Button } from "@hdm/ui/components/button";
import { describeError } from "@/lib/errors";

interface SubtitleHitsProps {
  /** 与主搜索框共用的关键词。 */
  query: string;
  /**
   * 与主列表同一套素材侧筛选（标签 / 虚拟夹 / 路径前缀等）。
   * `query` / 语义字段由本组件自行覆盖，不沿用列表的语义引擎。
   */
  filters: SearchRequest;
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
  { value: false, label: translate("字面") },
  { value: true, label: translate("语义") },
] as const;

/**
 * 字幕命中区（迭代 21 字面 / 迭代 22 语义，D-066 / D-069）。
 *
 * 有命中才展示；空结果整块隐藏，避免和技术说明抢主列表空态。
 * `semantic` 只影响字幕检索，不改 URL：主搜索框的「语义」是另一条独立链路。
 */
export function SubtitleHits({ query, filters, onPick }: SubtitleHitsProps) {
  const deferred = useDeferredValue(query.trim());
  const [semantic, setSemantic] = useState(false);
  const enabled = deferred.length > 0;

  const hits = useQuery({
    queryKey: ["subtitles", "search", deferred, semantic, filters],
    queryFn: ({ signal }) =>
      searchApi.subtitleHits(
        {
          ...filters,
          query: deferred,
          semantic_engine: semantic ? "subtitle" : undefined,
          semantic_query: undefined,
          similar_to_asset_id: undefined,
          semantic_fallback: undefined,
          page: 1,
          page_size: 20,
        },
        signal,
      ),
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

  if (!hits.isFetching && !errorText && items.length === 0 && hits.isFetched) {
    return null;
  }

  return (
    <div
      data-testid="subtitle-hits"
      className="shrink-0 border-b border-border/60 bg-muted/20 px-5 py-2"
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <Captions className="size-3.5 shrink-0" aria-hidden />
        <span>
          {" "}{translate("台词")}{" "}
          <span className="font-medium text-foreground">{hits.data?.total ?? items.length}</span>
          {assetCount > 0 ? translate(" · {{p0}} 个素材", { p0: assetCount }) : ""}
        </span>
        <div
          className="flex shrink-0 overflow-hidden rounded-md border border-border/70"
          role="group"
          aria-label={translate("字幕检索模式")}
        >
          {SUBTITLE_MODES.map((option) => (
            <button
              key={option.label}
              type="button"
              data-testid={`subtitle-mode-${option.value ? "semantic" : "literal"}`}
              aria-pressed={semantic === option.value}
              title={
                option.value
                  ? translate("按意思搜：用字幕窗口向量匹配（需已启用 bge-small-zh）")
                  : translate("按字面搜：trigram / 逐行匹配")
              }
              onClick={() => setSemantic(option.value)}
              className={`flex h-5 items-center px-2 text-[11px] transition-colors ${
                semantic === option.value
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        {hits.isFetching && <span>{translate("查询中…")}</span>}
        {errorText && (
          <span className="min-w-0 flex-1 truncate text-destructive">
            {needsTextModel ? translate("语义检索需先启用 bge-small-zh 文本模型") : errorText}
            <Button
              variant="ghost"
              size="sm"
              className="ml-1 h-5 px-1 text-[11px]"
              onClick={() => void hits.refetch()}
            >
              {" "}{translate("重试")}{" "}</Button>
          </span>
        )}
      </div>

      {items.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
          {items.map((item, index) => (
            <li key={`${item.asset_id}-${item.start_ms}-${index}`}>
              <button
                type="button"
                data-testid={`subtitle-hit-${index}`}
                onClick={() => onPick(item.asset_id, item.start_ms)}
                className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent"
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
                      title={translate("与查询的余弦相似度")}
                    >
                      {item.score.toFixed(3)}
                    </span>
                  )}
                  <Film className="size-3" aria-hidden />
                  <span className="max-w-[140px] truncate">{item.file_name}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
