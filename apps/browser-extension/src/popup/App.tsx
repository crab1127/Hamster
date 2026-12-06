import { useCallback, useEffect, useState } from "react";
import { Button } from "@hdm/ui/components/button";
import {
  describeTriedPorts,
  requestCollectList,
  requestHealth,
  requestRecent,
} from "@/shared/client";
import { API_BASE_URL, HEALTH_PATH, WEB_BASE_URL } from "@/shared/config";
import { MESSAGE } from "@/shared/messages";
import type {
  CollectTaskView,
  HealthReply,
  PageMediaReply,
  RecentItem,
  RecentReply,
} from "@/shared/messages";

/** 问当前标签页要一份媒体统计；内部页面（chrome://、扩展页）没有内容脚本，会抛错。 */
async function requestPageMedia(): Promise<PageMediaReply> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      return { ok: false, error: "找不到当前标签页" };
    }
    return (await chrome.tabs.sendMessage(tab.id, { type: MESSAGE.pageMedia })) as PageMediaReply;
  } catch {
    return { ok: false, error: "当前页面不允许注入脚本" };
  }
}

function StatusDot({ tone }: { tone: "ok" | "error" | "pending" }) {
  const color =
    tone === "ok" ? "bg-emerald-500" : tone === "error" ? "bg-destructive" : "bg-muted-foreground";
  return <span className={`inline-block size-1.5 shrink-0 rounded-full ${color}`} />;
}

const RECENT_STATUS: Record<RecentItem["status"], { label: string; tone: string }> = {
  done: { label: "已入库", tone: "text-emerald-700" },
  deduped: { label: "已存在", tone: "text-amber-700" },
  collecting: { label: "采集中", tone: "text-sky-700" },
  error: { label: "失败", tone: "text-destructive" },
};

/** 采集中的记录按任务 id 找实时进度；找不到就退回「采集中」。 */
function taskProgress(item: RecentItem, tasks: CollectTaskView[]): string | null {
  if (item.status !== "collecting") {
    return null;
  }
  const task = tasks.find((entry) => entry.id === item.detail);
  if (!task) {
    return null;
  }
  if (task.state === "completed") {
    return "完成";
  }
  if (task.state === "failed") {
    return "失败";
  }
  if (task.state === "cancelled") {
    return "已取消";
  }
  if (task.state === "paused") {
    return "已暂停";
  }
  return `${Math.round(task.progress * 100)}%`;
}

const POLL_MS = 2_000;

export default function App() {
  const [health, setHealth] = useState<HealthReply | null>(null);
  const [page, setPage] = useState<PageMediaReply | null>(null);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [tasks, setTasks] = useState<CollectTaskView[]>([]);
  const [pending, setPending] = useState(true);
  const [panelError, setPanelError] = useState<string | null>(null);

  const load = useCallback(
    (force = false) => Promise.all([requestHealth(force), requestPageMedia(), requestRecent()]),
    [],
  );

  const apply = useCallback(
    ([healthReply, pageReply, recentReply]: [HealthReply, PageMediaReply, RecentReply]) => {
      setHealth(healthReply);
      setPage(pageReply);
      if (recentReply.ok) {
        setRecent(recentReply.data);
      }
      setPending(false);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    void load().then((result) => {
      if (active) {
        apply(result);
      }
    });
    return () => {
      active = false;
    };
  }, [apply, load]);

  // 有「采集中」的记录就轮询任务列表，让 popup 停留时进度能走到 100%（验收 #4）。
  const hasCollecting = recent.some((item) => item.status === "collecting");
  useEffect(() => {
    if (!hasCollecting) {
      return;
    }
    let disposed = false;
    const poll = async () => {
      const reply = await requestCollectList();
      if (!disposed && reply.ok) {
        setTasks(reply.data);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [hasCollecting]);

  const handleRefresh = () => {
    setPending(true);
    // 「重新检测」要忽略上次记住的地址：用户可能刚把服务端换到别的端口。
    void load(true).then(apply);
  };

  /**
   * 侧栏只能在用户手势里打开（`chrome.sidePanel.open`）。
   * 这里必须先拿到窗口 id，所以有一次 await——如果浏览器判定手势丢失会 reject，
   * 错误直接摆在按钮下面，而不是静默什么都不发生。
   */
  const handleOpenPanel = async () => {
    setPanelError(null);
    try {
      const current = await chrome.windows.getCurrent();
      if (current.id === undefined) {
        throw new Error("找不到当前窗口");
      }
      await chrome.sidePanel.open({ windowId: current.id });
      window.close();
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : String(error));
    }
  };

  const healthTone = pending ? "pending" : health?.ok ? "ok" : "error";
  const healthText = pending
    ? "检测中…"
    : health?.ok
      ? `服务端已连接 · v${health.health.version}`
      : (health?.error ?? "未连接");
  const triedSpan = health && !health.ok ? describeTriedPorts(health.tried) : "";
  const healthDetail = health?.ok
    ? `${health.baseUrl}${HEALTH_PATH}`
    : triedSpan
      ? `已探测端口 ${triedSpan}，均无应答`
      : `请先启动 MediaForge（默认 ${API_BASE_URL}）`;

  return (
    <div className="flex w-72 flex-col gap-3 p-3">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="grid size-7 place-items-center rounded-md bg-primary text-[11px] font-semibold text-primary-foreground">
            MF
          </div>
          <div className="leading-tight">
            <p className="text-sm font-medium">MediaForge</p>
            <p className="text-[11px] text-muted-foreground">素材助手</p>
          </div>
        </div>
        <Button variant="ghost" size="xs" onClick={handleRefresh} disabled={pending}>
          {pending ? "检测中" : "重新检测"}
        </Button>
      </header>

      <section className="rounded-md border p-2.5">
        <div className="flex items-center gap-1.5">
          <StatusDot tone={healthTone} />
          <span className="text-xs font-medium">{healthText}</span>
        </div>
        <p className="mt-1 truncate text-[11px] text-muted-foreground" title={healthDetail}>
          {healthDetail}
        </p>
      </section>

      <section className="rounded-md border p-2.5">
        <p className="text-[11px] text-muted-foreground">当前页面</p>
        {page?.ok ? (
          <>
            <p className="mt-1 truncate text-xs font-medium" title={page.page.pageTitle}>
              {page.page.pageTitle || page.page.pageUrl}
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div className="rounded bg-muted/50 px-2 py-1.5">
                <p className="text-base leading-none font-semibold tabular-nums">
                  {page.page.imageCount}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">图片</p>
              </div>
              <div className="rounded bg-muted/50 px-2 py-1.5">
                <p className="text-base leading-none font-semibold tabular-nums">
                  {page.page.videoCount}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">视频</p>
              </div>
            </div>
          </>
        ) : (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {pending ? "读取中…" : (page?.error ?? "未读取到页面信息")}
          </p>
        )}
      </section>

      <section className="rounded-md border p-2.5" aria-label="最近入库">
        <div className="flex items-center justify-between">
          <p className="text-[11px] text-muted-foreground">最近入库</p>
          {recent.length > 0 && (
            <span className="text-[10px] tabular-nums text-muted-foreground">{recent.length} 条</span>
          )}
        </div>
        {recent.length === 0 ? (
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            还没有收藏记录。在网页上右键图片，或打开侧栏勾选后入库。
          </p>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {recent.slice(0, 5).map((item) => {
              const status = RECENT_STATUS[item.status];
              const progress = taskProgress(item, tasks);
              return (
                <li key={item.key} className="flex items-center gap-1.5 text-[11px]">
                  <span className="min-w-0 flex-1 truncate" title={item.url}>
                    {item.label}
                  </span>
                  <span
                    className={`shrink-0 tabular-nums ${progress ? "text-sky-700" : status.tone}`}
                    title={item.detail}
                  >
                    {progress ?? status.label}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="flex gap-2">
        <Button className="flex-1" variant="outline" onClick={() => void handleOpenPanel()}>
          打开侧栏
        </Button>
        <Button className="flex-1" onClick={() => void chrome.tabs.create({ url: WEB_BASE_URL })}>
          素材库
        </Button>
      </div>

      {panelError && (
        <p className="text-[10px] leading-relaxed text-destructive">打开侧栏失败：{panelError}</p>
      )}

      {import.meta.env.DEV && (
        <p className="text-[10px] leading-relaxed text-muted-foreground">
          开发模式：改 popup 代码热更新；改 background / content 会自动重载扩展。
        </p>
      )}
    </div>
  );
}
