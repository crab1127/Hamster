import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@hdm/ui/components/button";
import { Bell, ImageOff, Library, Link2, RefreshCw, ScanSearch, TriangleAlert } from "lucide-react";
import {
  describeTriedPorts,
  requestHealth,
  requestNetwork,
  requestRecent,
  requestSniff,
} from "@/shared/client";
import { WEB_BASE_URL } from "@/shared/config";
import { startKeepalive, stopKeepalive } from "@/shared/keepalive";
import {
  DEFAULT_FILTER,
  describeSkipped,
  filterMedia,
  isTiny,
  sortMedia,
} from "@/shared/media";
import type {
  MediaFilter,
  MediaItem,
  MediaKind,
  MediaSniffResult,
  MediaSort,
  NetworkSnapshot,
} from "@/shared/media";
import { mergeMedia } from "@/shared/merge";
import type { HealthReply } from "@/shared/messages";
import { FilterBar, FilterEmpty } from "./FilterBar";
import { MediaCard } from "./MediaCard";
import { ProbePanel } from "./ProbePanel";
import { useIngest } from "./useIngest";
import { isSniffable, resolveTargetTab } from "./target-tab";
import type { TargetTab } from "./target-tab";

/** 大页面一次渲染 60 条就够翻一阵子，剩下的按需展开（验收 #8 允许分页而不是虚拟列表）。 */
const PAGE_SIZE = 60;

/**
 * 网络快照的轮询间隔（D-074）。
 *
 * 侧栏是长期打开的嗅探面板：用户常常是「打开页面 → 开侧栏 → 点播放」，
 * 而 m3u8 / 分片 / 懒加载图都是之后才发出的。只在页面 `complete` 时拉一次，
 * 这些后到的请求就永远不显示——数据其实已经进了后台记录，差的是这一步拉取。
 * 拉取本身很轻（一次消息 + 内存里的 Map），2s 足够跟手又不会打扰 worker。
 */
const LIVE_POLL_MS = 2_000;

/**
 * 骨架屏的最长寿命。
 *
 * 正常路径最慢也就 `client.ts` 那 2.5s 超时；超过这个时间还在 loading，说明**状态机
 * 根本没跑起来**（而不是某一趟请求慢）。常见原因只有两种：侧栏页面在扩展重载后失去
 * 上下文（`chrome.*` 不回包），或页面脚本是上一个扩展实例留下的。
 * 无限骨架屏既不能自证也不能自救，这里到点就转成带原因的失败态 + 两个出口。
 */
const WATCHDOG_MS = 6_000;

/** 侧栏顶部的两个功能：看这一页有什么 / 解析我手上的链接（迭代 23）。 */
const MODES = [
  { value: "sniff", label: "嗅探", icon: ScanSearch },
  { value: "probe", label: "解析", icon: Link2 },
] as const;

type Mode = (typeof MODES)[number]["value"];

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

/** 卡片回填的尺寸，按 scope 隔离（换页后旧数据自然失效）。 */
interface MeasuredDims {
  key: string;
  value: Record<string, { width: number; height: number }>;
}

const NO_ITEMS: MediaItem[] = [];
const NO_DIMS: Record<string, { width: number; height: number }> = {};

function StatusDot({ health, checking }: { health: HealthReply | null; checking: boolean }) {
  const tone = checking
    ? "bg-muted-foreground animate-pulse"
    : health?.ok
      ? "bg-emerald-500"
      : "bg-destructive";
  const label = checking ? "正在检测服务端" : health?.ok ? "服务端已连接" : "服务端未连接";
  return <span className={`size-1.5 shrink-0 rounded-full ${tone}`} title={label} aria-label={label} />;
}

function LoadingCards() {
  return (
    <div
      className="grid gap-1.5 p-1.5"
      style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))" }}
      aria-label="正在嗅探页面"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="animate-pulse overflow-hidden rounded-md border">
          <div className="aspect-4/3 w-full bg-muted" />
          <div className="space-y-1 p-1.5">
            <div className="h-2 w-3/4 rounded bg-muted" />
            <div className="h-2 w-1/2 rounded bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const [mode, setMode] = useState<Mode>("sniff");
  const [tab, setTab] = useState<TargetTab | null>(null);
  const [tabReady, setTabReady] = useState(false);
  /** 解析标签页失败/超时的原因；读不到窗口时 UI 要能说清，而不是只剩骨架屏。 */
  const [tabIssue, setTabIssue] = useState<string | null>(null);
  /** 已经超时的那次嗅探（值 = sniffKey），换页/换序号自然失效。 */
  const [slowKey, setSlowKey] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<SniffSnapshot>({
    key: "",
    status: "ready",
    result: null,
    network: null,
    error: null,
  });
  const [health, setHealth] = useState<HealthReply | null>(null);
  const [checking, setChecking] = useState(true);
  const [filter, setFilter] = useState<MediaFilter>(DEFAULT_FILTER);
  const [sort, setSort] = useState<MediaSort>("default");
  const [paging, setPaging] = useState<Paging>({ key: "", size: PAGE_SIZE });
  const [dims, setDims] = useState<MeasuredDims>({ key: "", value: NO_DIMS });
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

  // 打开面板就等于“用户看到了收藏反馈”：把右键单张收藏攒下的角标清掉。
  // popup 下线后这条职责归侧栏（D-075），返回值这里不用，只为触发后台的清理分支。
  useEffect(() => {
    void requestRecent();
  }, []);

  // 侧栏常驻：跟着窗口里的激活页走，切页 / 导航 / 刷新都要重新嗅探。
  useEffect(() => {
    let disposed = false;

    const sync = async () => {
      const { tab: next, reason } = await resolveTargetTab();
      if (disposed) {
        return;
      }
      // 超时 = 侧栏页面的扩展上下文已经废了（重载扩展后没关的面板）。这条必须说出来：
      // 用户会以为是网页的问题，然后一直点「刷新页面」。
      setTabIssue(
        reason === "timeout"
          ? "读不到当前标签页：这个侧栏页面在扩展重载后已经失去上下文，点下面的「重新载入侧栏」"
          : null,
      );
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
    // 两路内部都带超时（`shared/client.ts`），不会挂死；这里的 catch 只兜意外的同步异常，
    // 免得一个 reject 就让侧栏永远停在骨架屏。
    void Promise.all([requestSniff(tabId), requestNetwork(tabId)])
      .then(([domReply, netReply]) => {
        if (cancelled) {
          return;
        }
        if (!domReply.ok) {
          // 留在控制台便于排查：页面里贴什么错，这一行就是源头。
          console.warn("[MediaForge] 页面嗅探失败", { tabId, error: domReply.error });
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
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setSnapshot({
          key: sniffKey,
          status: "error",
          result: null,
          network: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [tabId, tabUrl, sniffKey]);

  // 侧栏常开：网络上这一路会**持续**长出新条目（播放器换源、分片、懒加载），
  // 只靠上面那一次拉取会把后到的全挡在门外。这里轻量轮询，`updatedAt` 变了才换 state。
  useEffect(() => {
    if (tabId === null || !isSniffable(tabUrl)) {
      return;
    }

    let disposed = false;
    const pull = async () => {
      const reply = await requestNetwork(tabId);
      if (disposed || !reply.ok) {
        return;
      }
      const fresh = reply.snapshot;
      setSnapshot((prev) =>
        // 只认当前这一页的快照：换页后旧 key 的结果直接丢掉。
        prev.key === sniffKey && fresh.updatedAt > (prev.network?.updatedAt ?? 0)
          ? { ...prev, network: fresh }
          : prev,
      );
    };

    const timer = setInterval(() => void pull(), LIVE_POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [tabId, tabUrl, sniffKey]);

  // 骨架屏看门狗：到点还没结果，就不是「慢」而是「卡」，转成可解释的失败态。
  useEffect(() => {
    if (tabId === null || !isSniffable(tabUrl)) {
      return;
    }
    const timer = setTimeout(() => setSlowKey(sniffKey), WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [sniffKey, tabId, tabUrl]);

  // 页面不支持嗅探（chrome:// / 扩展商店 / PDF）：不请求，直接把原因摆在列表位置。
  const unsupported = tab !== null && !isSniffable(tabUrl);
  const noTab = tabReady && tab === null;
  // key 对不上 = 换了页面但结果还没回来，按 loading 渲染，避免闪一下上一页的列表。
  const stale = snapshot.key !== sniffKey;
  const slow = stale && slowKey === sniffKey;

  const status: "loading" | "ready" | "error" | "unsupported" | "empty" = unsupported
    ? "unsupported"
    : tabIssue !== null
      ? "error"
      : noTab
        ? "empty"
        : stale
          ? slow
            ? "error"
            : "loading"
          : snapshot.status;

  const errorText =
    tabIssue ??
    (slow
      ? `等了 ${WATCHDOG_MS / 1000} 秒还没拿到这一页的素材（标签页 ${tabId ?? "-"}）。页面脚本可能已经失效：先点「刷新页面」；如果它还在转，点「重新载入侧栏」。`
      : (snapshot.error ?? "未知错误"));

  const result = status === "ready" ? snapshot.result : null;

  // 三路合并：DOM 保顺序在前，网络与 performance 补充追加在后（D-069）。
  const merged = useMemo(
    () =>
      result === null
        ? null
        : mergeMedia(result.items, snapshot.network, result.resources ?? []),
    [result, snapshot.network],
  );

  /** 卡片回填的尺寸叠在合并结果上：分辨率筛选靠它，否则懒加载图永远是「未知」。 */
  const items = useMemo(() => {
    const base = merged?.items ?? NO_ITEMS;
    const known = dims.key === sniffKey ? dims.value : NO_DIMS;
    if (Object.keys(known).length === 0) {
      return base;
    }
    return base.map((item) => {
      const measured = known[item.id];
      if (measured === undefined) {
        return item;
      }
      return { ...item, width: measured.width, height: measured.height };
    });
  }, [merged, dims, sniffKey]);

  const counts = useMemo(() => {
    const base: Record<MediaKind | "all", number> = { all: items.length, image: 0, video: 0, audio: 0 };
    for (const item of items) {
      base[item.kind] += 1;
    }
    return base;
  }, [items]);

  const tinyCount = useMemo(() => items.filter((item) => isTiny(item)).length, [items]);

  const visible = useMemo(() => sortMedia(filterMedia(items, filter), sort), [items, filter, sort]);

  // 翻页进度跟着「页面 + 筛选 + 排序」走：换了任一项自然回到第一页，不需要在 effect 里重置。
  const filterKey = `${filter.kind}|${filter.resolution}|${filter.minEdge}|${filter.size}|${filter.minSize}|${filter.ext}|${filter.orientation}|${filter.hideTiny}`;
  const listKey = `${sniffKey}|${filterKey}|${sort}`;
  const limit = paging.key === listKey ? paging.size : PAGE_SIZE;

  // 入库编排：勾选集合、图片并发队列、音视频采集任务与进度（批次 5 / D-071）。
  // pageUrl 用嗅探结果里的真实页面地址（tab.url 可能是重定向前的），兜底 tab.url。
  const ingestPageUrl = result?.pageUrl || tabUrl;
  const ingest = useIngest(sniffKey, ingestPageUrl, tab?.title ?? "");

  /** 卡片加载出真实尺寸后回填（只在原本未知时调用）。 */
  const onMeasured = useCallback(
    (id: string, width: number, height: number) => {
      setDims((prev) => {
        const base = prev.key === sniffKey ? prev.value : NO_DIMS;
        if (base[id]?.width === width && base[id]?.height === height) {
          return prev;
        }
        return { key: sniffKey, value: { ...base, [id]: { width, height } } };
      });
    },
    [sniffKey],
  );

  /** 可见条目里可勾选的全部 id（全选只作用于当前筛选，避免误选被隐藏的小图）。 */
  const visibleIds = useMemo(
    () => visible.filter((item) => item.importable).map((item) => item.id),
    [visible],
  );
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => ingest.selected.has(id));
  const selectedCount = ingest.selected.size;
  const doneCount = useMemo(
    () =>
      items.filter((item) => {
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

  const sniffing = mode === "sniff";

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className="flex items-start justify-between gap-2 border-b px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <img
              src="/logo.svg"
              alt=""
              className="size-4 shrink-0 rounded-[4px] bg-white shadow-sm ring-1 ring-black/10"
            />
            <StatusDot health={health} checking={checking} />
            <h1 className="text-sm font-semibold">MediaForge</h1>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={tab?.url}>
            {tab?.title || tab?.url || (tabIssue !== null ? "读不到当前标签页" : tabReady ? "没有可嗅探的标签页" : "正在读取当前标签页…")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {sniffing && (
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
          )}
        </div>
      </header>

      {/* 两个功能平铺在顶上：嗅探「这一页有什么」、解析「我手上这个链接」。 */}
      <div className="flex items-center gap-1 border-b px-3 py-1.5">
        {MODES.map((option) => {
          const active = mode === option.value;
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => setMode(option.value)}
              aria-pressed={active}
              className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
                active ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
              }`}
            >
              <Icon className="size-3.5" />
              {option.label}
            </button>
          );
        })}
      </div>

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

      {sniffing && status === "ready" && items.length > 0 && (
        <>
          <FilterBar
            filter={filter}
            onChange={setFilter}
            sort={sort}
            onSortChange={setSort}
            items={items}
            counts={counts}
            tinyCount={tinyCount}
            shown={visible.length}
          />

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
        </>
      )}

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

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!sniffing && (
          <ProbePanel
            pageUrl={tabUrl}
            pageTitle={tab?.title ?? ""}
            busy={ingest.creating}
            onCollect={(url, kind, label, selector) => {
              void ingest.startCollect(url, kind, label, selector);
            }}
            onImportImage={(url, label, referer) => {
              void ingest.importDirect(url, label, referer);
            }}
          />
        )}

        {sniffing && status === "loading" && <LoadingCards />}

        {sniffing && (status === "error" || status === "unsupported" || status === "empty") && (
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
                  : errorText}
            </p>
            {status !== "empty" && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {/* 内容脚本失效时「重试」没用（消息还是发给那个死掉的实例），得让页面重新注入。 */}
                {status === "error" && tabId !== null && (
                  <Button variant="outline" size="xs" onClick={() => void chrome.tabs.reload(tabId)}>
                    刷新页面
                  </Button>
                )}
                {/* 面板自己的扩展上下文废了：只能整页重载，刷新网页不会有任何用。 */}
                {(tabIssue !== null || slow) && (
                  <Button variant="outline" size="xs" onClick={() => location.reload()}>
                    重新载入侧栏
                  </Button>
                )}
                <Button variant="outline" size="xs" onClick={handleRefresh}>
                  重试
                </Button>
              </div>
            )}
          </div>
        )}

        {sniffing && status === "ready" && items.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <ImageOff className="size-6 text-muted-foreground" />
            <p className="text-xs font-medium">这一页没有找到可入库的素材</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              已扫描页面元素与这一页发出的网络请求；播放器自己拼的内联流（blob:）只能走整页采集，
              或者切到「解析」把页面地址交给 yt-dlp。
            </p>
          </div>
        )}

        {sniffing && status === "ready" && items.length > 0 && visible.length === 0 && (
          <FilterEmpty onClear={() => setFilter(DEFAULT_FILTER)} />
        )}

        {sniffing && status === "ready" && visible.length > 0 && (
          <>
            {result?.truncated && (
              <p className="px-3 py-1.5 text-[10px] text-muted-foreground">
                页面素材过多，只列出前 {items.length} 条。
              </p>
            )}
            <ul
              className="grid gap-1.5 p-1.5"
              style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))" }}
            >
              {visible.slice(0, limit).map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  selected={ingest.selected.has(item.id)}
                  onToggle={ingest.toggle}
                  state={ingest.importStates[item.id]}
                  measured={onMeasured}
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
            {sniffing && status === "ready" ? `共 ${items.length} 条` : sniffing ? "—" : "链接解析"}
            {sniffing && status === "ready" && merged && merged.discovered > 0
              ? ` · 额外发现 ${merged.discovered} 条`
              : ""}
            {sniffing && status === "ready" && visible.length !== items.length
              ? ` · 显示 ${visible.length} 条`
              : ""}
            {sniffing && status === "ready" && doneCount > 0 ? ` · 已入库 ${doneCount}` : ""}
            {sniffing && status === "ready" && errorCount > 0 ? ` · 失败 ${errorCount}` : ""}
          </p>
          {sniffing && sniffNotes && <p className="mt-0.5 text-[10px] leading-snug">{sniffNotes}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="outline"
            size="xs"
            title="通知"
            aria-label="打开通知"
            onClick={() =>
              void chrome.tabs.create({ url: `${WEB_BASE_URL.replace(/\/$/, "")}/notifications` })
            }
          >
            <Bell />
            通知
          </Button>
          <Button
            variant="outline"
            size="xs"
            onClick={() => void chrome.tabs.create({ url: WEB_BASE_URL })}
          >
            <Library />
            素材库
          </Button>
        </div>
      </footer>
    </div>
  );
}
