import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@hdm/ui/components/button";
import { ImageOff, Library, RefreshCw, TriangleAlert } from "lucide-react";
import { describeTriedPorts, requestHealth, requestNetwork, requestSniff } from "@/shared/client";
import { WEB_BASE_URL } from "@/shared/config";
import { startKeepalive, stopKeepalive } from "@/shared/keepalive";
import { describeSkipped, isTiny, sortMedia, TINY_EDGE } from "@/shared/media";
import type { MediaItem, MediaSniffResult, MediaSort, NetworkSnapshot } from "@/shared/media";
import { mergeMedia } from "@/shared/merge";
import type { HealthReply } from "@/shared/messages";
import { MediaRow } from "./MediaRow";
import { useIngest } from "./useIngest";
import { isSniffable, resolveTargetTab } from "./target-tab";
import type { TargetTab } from "./target-tab";

/** 大页面一次渲染 60 条就够翻一阵子，剩下的按需展开（验收 #8 允许分页而不是虚拟列表）。 */
const PAGE_SIZE = 60;

const KIND_TABS = [
  { value: "all", label: "全部" },
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
  { value: "audio", label: "音频" },
] as const;

type KindFilter = (typeof KIND_TABS)[number]["value"];

const SORT_OPTIONS: { value: MediaSort; label: string }[] = [
  { value: "default", label: "页面顺序" },
  { value: "size", label: "按大小" },
  { value: "dimensions", label: "按尺寸" },
];

/**
 * 一次嗅探的结果，带 `key`（标签页 + URL + 刷新序号）。
 *
 * 渲染时拿当前 key 和它比：不一致就说明「换了页面、结果还没回来」，
 * 直接按 loading 渲染。这样不用在 effect 里同步 setState 切 loading（会多一轮渲染）。
 */
interface SniffSnapshot {
  key: string;
  status: "ready" | "error";
  result: MediaSniffResult | null;
  /** 网络这一路挂了只降级成空快照，不影响 DOM 结果。 */
  network: NetworkSnapshot | null;
  error: string | null;
}

interface Paging {
  key: string;
  size: number;
}

const NO_ITEMS: MediaItem[] = [];

function StatusDot({ health, checking }: { health: HealthReply | null; checking: boolean }) {
  const tone = checking
    ? "bg-muted-foreground animate-pulse"
    : health?.ok
      ? "bg-emerald-500"
      : "bg-destructive";
  const label = checking ? "正在检测服务端" : health?.ok ? "服务端已连接" : "服务端未连接";
  return <span className={`size-1.5 shrink-0 rounded-full ${tone}`} title={label} aria-label={label} />;
}

function LoadingRows() {
  return (
    <ul className="space-y-0.5 p-1.5" aria-label="正在嗅探页面">
      {Array.from({ length: 6 }, (_, index) => (
        <li key={index} className="flex animate-pulse items-center gap-2.5 p-1.5">
          <div className="size-12 shrink-0 rounded bg-muted" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-2.5 w-2/3 rounded bg-muted" />
            <div className="h-2 w-1/2 rounded bg-muted" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function App() {
  const [tab, setTab] = useState<TargetTab | null>(null);
  const [tabReady, setTabReady] = useState(false);
  const [snapshot, setSnapshot] = useState<SniffSnapshot>({
    key: "",
    status: "ready",
    result: null,
    network: null,
    error: null,
  });
  const [health, setHealth] = useState<HealthReply | null>(null);
  const [checking, setChecking] = useState(true);
  const [kind, setKind] = useState<KindFilter>("all");
  const [hideTiny, setHideTiny] = useState(false);
  const [sort, setSort] = useState<MediaSort>("default");
  const [paging, setPaging] = useState<Paging>({ key: "", size: PAGE_SIZE });
  const [nonce, setNonce] = useState(0);

  const tabIdRef = useRef<number | null>(null);

  const checkHealth = useCallback((force = false) => {
    setChecking(true);
    void requestHealth(force).then((reply) => {
      setHealth(reply);
      setChecking(false);
    });
  }, []);

  // 首次进来只探一次：这里不提前 setChecking/true，初值已经是「检测中」。
  useEffect(() => {
    let active = true;
    void requestHealth().then((reply) => {
      if (!active) {
        return;
      }
      setHealth(reply);
      setChecking(false);
    });
    return () => {
      active = false;
    };
  }, []);

  // 侧栏开着就拴住 service worker：否则它空闲 30 秒被回收，之后的懒加载 / 分片全漏。
  useEffect(() => {
    startKeepalive();
    return stopKeepalive;
  }, []);

  // 侧栏常驻：跟着窗口里的激活页走，切页 / 导航 / 刷新都要重新嗅探。
  useEffect(() => {
    let disposed = false;

    const sync = async () => {
      const next = await resolveTargetTab();
      if (disposed) {
        return;
      }
      setTab((prev) =>
        prev &&
        next &&
        prev.id === next.id &&
        prev.url === next.url &&
        prev.title === next.title
          ? prev
          : next,
      );
      setTabReady(true);
    };

    const onActivated = () => {
      void sync();
    };

    const onUpdated = (tabId: number, info: chrome.tabs.OnUpdatedInfo) => {
      // 别的标签页加载完不该让侧栏重扫。
      if (tabId !== tabIdRef.current) {
        return;
      }
      if (info.url !== undefined) {
        void sync();
      }
      if (info.status === "complete") {
        // 同一地址刷新（F5 / 页面自己 reload）url 没变，靠这里补一次嗅探。
        setNonce((value) => value + 1);
      }
    };

    void sync();
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      disposed = true;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);

  const tabId = tab?.id ?? null;
  const tabUrl = tab?.url ?? "";
  const sniffKey = `${tabId ?? "-"}|${tabUrl}|${nonce}`;

  useEffect(() => {
    tabIdRef.current = tabId;
  }, [tabId]);

  useEffect(() => {
    if (tabId === null || !isSniffable(tabUrl)) {
      return;
    }

    let cancelled = false;
    // 两路并行：DOM 在页面里（内容脚本），网络在 service worker 里（webRequest 只有它有）。
    void Promise.all([requestSniff(tabId), requestNetwork(tabId)]).then(([domReply, netReply]) => {
      if (cancelled) {
        return;
      }
      setSnapshot(
        domReply.ok
          ? {
              key: sniffKey,
              status: "ready",
              result: domReply.result,
              network: netReply.ok ? netReply.snapshot : null,
              error: null,
            }
          : { key: sniffKey, status: "error", result: null, network: null, error: domReply.error },
      );
    });

    return () => {
      cancelled = true;
    };
  }, [tabId, tabUrl, sniffKey]);

  // 页面不支持嗅探（chrome:// / 扩展商店 / PDF）：不请求，直接把原因摆在列表位置。
  const unsupported = tab !== null && !isSniffable(tabUrl);
  const noTab = tabReady && tab === null;
  // key 对不上 = 换了页面但结果还没回来，按 loading 渲染，避免闪一下上一页的列表。
  const stale = snapshot.key !== sniffKey;

  const status: "loading" | "ready" | "error" | "unsupported" | "empty" = unsupported
    ? "unsupported"
    : noTab
      ? "empty"
      : stale
        ? "loading"
        : snapshot.status;

  const result = status === "ready" ? snapshot.result : null;

  // 三路合并：DOM 保顺序在前，网络与 performance 补充追加在后（D-069）。
  const merged = useMemo(
    () =>
      result === null
        ? null
        : mergeMedia(result.items, snapshot.network, result.resources ?? []),
    [result, snapshot.network],
  );
  const items = merged?.items ?? NO_ITEMS;

  const counts = useMemo(() => {
    const base = { all: items.length, image: 0, video: 0, audio: 0 };
    for (const item of items) {
      base[item.kind] += 1;
    }
    return base;
  }, [items]);

  const tinyCount = useMemo(() => items.filter((item) => isTiny(item)).length, [items]);

  const visible = useMemo(
    () =>
      sortMedia(
        items.filter(
          (item) => (kind === "all" || item.kind === kind) && (!hideTiny || !isTiny(item)),
        ),
        sort,
      ),
    [items, kind, hideTiny, sort],
  );

  // 翻页进度跟着「页面 + 筛选 + 排序」走：换了任一项自然回到第一页，不需要在 effect 里重置。
  const listKey = `${sniffKey}|${kind}|${hideTiny}|${sort}`;
  const limit = paging.key === listKey ? paging.size : PAGE_SIZE;

  // 入库编排：勾选集合、图片并发队列、音视频采集任务与进度（批次 5 / D-071）。
  // pageUrl 用嗅探结果里的真实页面地址（tab.url 可能是重定向前的），兜底 tab.url。
  const ingestPageUrl = result?.pageUrl || tabUrl;
  const ingest = useIngest(sniffKey, ingestPageUrl, tab?.title ?? "");

  /** 可见条目里可勾选的全部 id（全选只作用于当前筛选，避免误选被隐藏的小图）。 */
  const visibleIds = useMemo(() => visible.map((item) => item.id), [visible]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => ingest.selected.has(id));
  const selectedCount = ingest.selected.size;
  const doneCount = useMemo(
    () => items.filter((item) => {
      const phase = ingest.importStates[item.id]?.phase;
      return phase === "done" || phase === "deduped";
    }).length,
    [items, ingest.importStates],
  );
  const errorCount = useMemo(
    () => items.filter((item) => ingest.importStates[item.id]?.phase === "error").length,
    [items, ingest.importStates],
  );

  const handleRefresh = () => {
    setNonce((value) => value + 1);
    if (health === null || !health.ok) {
      checkHealth(true);
    }
  };

  const tried = health && !health.ok ? describeTriedPorts(health.tried) : "";
  const healthDetail = tried
    ? `已探测端口 ${tried}，均无应答。请先启动桌面版或 pnpm dev:server。`
    : "请先启动 MediaForge 桌面版（或 pnpm dev:server）。";
  const skippedText = result ? describeSkipped(result.skipped) : null;
  // 被忽略的东西要一并交代：静默丢弃会让用户以为扩展漏了。
  const sniffNotes = [
    skippedText,
    snapshot.network && snapshot.network.segments > 0
      ? `已忽略 ${snapshot.network.segments} 个流分片`
      : null,
    snapshot.network?.truncated ? "网络记录过多，只保留前面的一部分" : null,
  ]
    .filter((note): note is string => Boolean(note))
    .join("；");

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className="flex items-start justify-between gap-2 border-b px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <StatusDot health={health} checking={checking} />
            <h1 className="text-sm font-semibold">页面素材</h1>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={tab?.url}>
            {tab?.title || tab?.url || (tabReady ? "没有可嗅探的标签页" : "正在读取当前标签页…")}
          </p>
        </div>
        <Button
          variant="ghost"
          size="xs"
          onClick={handleRefresh}
          disabled={status === "loading"}
          title="重新嗅探当前页"
        >
          <RefreshCw className={status === "loading" ? "animate-spin" : undefined} />
          刷新
        </Button>
      </header>

      {!checking && health !== null && !health.ok && (
        <div className="flex items-start gap-2 border-b bg-amber-500/10 px-3 py-2">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium text-amber-700">未连接 MediaForge 服务端</p>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{healthDetail}</p>
          </div>
          <Button variant="outline" size="xs" onClick={() => checkHealth(true)}>
            重试
          </Button>
        </div>
      )}

      {status === "ready" && items.length > 0 && (
        <>
          <div className="flex flex-wrap gap-1 border-b px-3 py-2">
            {KIND_TABS.map((option) => {
              const active = kind === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setKind(option.value)}
                  aria-pressed={active}
                  className={`rounded-full px-2 py-0.5 text-[11px] transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted/70"
                  }`}
                >
                  {option.label}
                  <span className="ml-1 tabular-nums opacity-70">{counts[option.value]}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
            {tinyCount > 0 ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={hideTiny}
                  onChange={(event) => setHideTiny(event.target.checked)}
                  className="size-3 accent-primary"
                />
                隐藏小图（短边 &lt; {TINY_EDGE}px，{tinyCount} 个）
              </label>
            ) : (
              <span className="text-[11px] text-muted-foreground">按页面顺序排列</span>
            )}
            <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
              排序
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as MediaSort)}
                aria-label="排序方式"
                className="rounded border bg-background px-1 py-0.5 text-[11px] text-foreground"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* 批量入库条：全选作用于当前筛选结果，入库按 kind 分流（图片 import / 音视频 collect）。 */}
          <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={(event) => ingest.selectMany(visibleIds, event.target.checked)}
                aria-label="全选当前筛选结果"
                className="size-3.5 accent-primary"
              />
              全选
            </label>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              已选 {selectedCount}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <Button
                size="xs"
                onClick={() => void ingest.importSelected(items)}
                disabled={selectedCount === 0 || ingest.running}
                aria-label="入库选中"
              >
                {ingest.running
                  ? "入库中…"
                  : `入库选中${selectedCount > 0 ? ` (${selectedCount})` : ""}`}
              </Button>
              <Button
                variant="outline"
                size="xs"
                onClick={ingest.collectPage}
                disabled={ingest.creating || !ingestPageUrl}
                title="把整个页面地址交给 yt-dlp（B 站 / YouTube 这类 blob: 流必须走这里）"
                aria-label="采集本页"
              >
                采集本页
              </Button>
            </div>
          </div>

          {/* 采集任务进度：与页面解耦，切页后仍继续显示（yt-dlp 异步下载）。 */}
          {ingest.tasks.length > 0 && (
            <div className="space-y-1 border-b px-3 py-1.5" aria-label="采集任务进度">
              {ingest.tasks.slice(0, 3).map((task) => (
                <div key={task.id} className="flex items-center gap-2 text-[11px]">
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      task.state === "completed"
                        ? "bg-emerald-500"
                        : task.state === "failed" || task.state === "cancelled"
                          ? "bg-destructive"
                          : "bg-sky-500 animate-pulse"
                    }`}
                  />
                  <span className="min-w-0 flex-1 truncate" title={task.url}>
                    {task.title || task.url}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {task.state === "failed"
                      ? (task.error ?? "失败")
                      : task.state === "completed"
                        ? "完成"
                        : task.state === "paused"
                          ? "已暂停"
                          : task.state === "cancelled"
                            ? "已取消"
                            : `${Math.round(task.progress * 100)}%`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {status === "loading" && <LoadingRows />}

        {(status === "error" || status === "unsupported" || status === "empty") && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <ImageOff className="size-6 text-muted-foreground" />
            <p className="text-xs font-medium">
              {status === "empty" ? "没有可嗅探的标签页" : "无法读取这一页的素材"}
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {status === "unsupported"
                ? "浏览器内部页、扩展商店、PDF 预览没有内容脚本，换个普通网页再试。"
                : status === "empty"
                  ? "切到一个普通网页标签页后再打开侧栏。"
                  : (snapshot.error ?? "未知错误")}
            </p>
            {status !== "empty" && (
              <Button variant="outline" size="xs" onClick={handleRefresh}>
                重试
              </Button>
            )}
          </div>
        )}

        {status === "ready" && items.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <ImageOff className="size-6 text-muted-foreground" />
            <p className="text-xs font-medium">这一页没有找到可入库的素材</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              已扫描页面元素与这一页发出的网络请求；播放器自己拼的内联流（blob:）只能走整页采集。
            </p>
          </div>
        )}

        {status === "ready" && items.length > 0 && visible.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <p className="text-xs font-medium">当前筛选下没有素材</p>
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setKind("all");
                setHideTiny(false);
              }}
            >
              清除筛选
            </Button>
          </div>
        )}

        {status === "ready" && visible.length > 0 && (
          <>
            {result?.truncated && (
              <p className="px-3 py-1.5 text-[10px] text-muted-foreground">
                页面素材过多，只列出前 {items.length} 条。
              </p>
            )}
            <ul className="space-y-0.5 p-1.5">
              {visible.slice(0, limit).map((item) => (
                <MediaRow
                  key={item.id}
                  item={item}
                  selected={ingest.selected.has(item.id)}
                  onToggle={ingest.toggle}
                  state={ingest.importStates[item.id]}
                />
              ))}
            </ul>
            {visible.length > limit && (
              <div className="px-3 pb-3">
                <Button
                  variant="outline"
                  size="xs"
                  className="w-full"
                  onClick={() => setPaging({ key: listKey, size: limit + PAGE_SIZE })}
                >
                  再显示 {PAGE_SIZE} 条（还剩 {visible.length - limit} 条）
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <footer className="flex items-end justify-between gap-2 border-t px-3 py-2">
        <div className="min-w-0 text-[11px] text-muted-foreground">
          <p className="tabular-nums">
            {status === "ready" ? `共 ${items.length} 条` : "—"}
            {status === "ready" && merged && merged.discovered > 0
              ? ` · 额外发现 ${merged.discovered} 条`
              : ""}
            {status === "ready" && visible.length !== items.length
              ? ` · 显示 ${visible.length} 条`
              : ""}
            {status === "ready" && doneCount > 0 ? ` · 已入库 ${doneCount}` : ""}
            {status === "ready" && errorCount > 0 ? ` · 失败 ${errorCount}` : ""}
          </p>
          {sniffNotes && <p className="mt-0.5 text-[10px] leading-snug">{sniffNotes}</p>}
        </div>
        <Button
          variant="outline"
          size="xs"
          onClick={() => void chrome.tabs.create({ url: WEB_BASE_URL })}
        >
          <Library />
          素材库
        </Button>
      </footer>
    </div>
  );
}
