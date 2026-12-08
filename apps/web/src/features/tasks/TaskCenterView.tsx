import { useState } from "react";
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  ChevronRight,
  Download,
  FolderSearch,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { Progress } from "@hdm/ui/components/progress";
import type { TaskGroupDTO, TaskItemDTO, TaskSource, TaskState } from "@/api/types";
import { describeError } from "@/lib/errors";
import { useTaskActions, useTasks } from "./useTasks";

const SOURCE_ICON: Record<TaskSource, LucideIcon> = {
  download: Download,
  scan: FolderSearch,
  analysis: Sparkles,
  model: Box,
  tool: Wrench,
};

/** 状态点：跑着的转圈、失败的警示、排队的灰点。 */
function StateMark({ state }: { state: TaskState }) {
  if (state === "running") {
    return <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-primary" aria-hidden />;
  }
  if (state === "failed") {
    return (
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
    );
  }
  return (
    <span
      className="mt-1.5 size-2 shrink-0 rounded-full bg-muted-foreground/40"
      aria-hidden
    />
  );
}

function TaskRow({
  item,
  busy,
  onCancel,
  onRetry,
}: {
  item: TaskItemDTO;
  busy: boolean;
  onCancel: (item: TaskItemDTO) => void;
  onRetry: (item: TaskItemDTO) => void;
}) {
  const percent =
    typeof item.progress === "number"
      ? Math.min(100, Math.max(0, Math.round(item.progress * 100)))
      : null;

  return (
    <li className="flex items-start gap-3 px-4 py-2.5">
      <StateMark state={item.state} />

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate text-xs" title={item.title}>
            {item.title}
          </p>
          {item.subtitle && (
            <span className="shrink-0 text-[11px] text-muted-foreground">{item.subtitle}</span>
          )}
        </div>

        {item.detail && (
          <p className="truncate text-[11px] text-muted-foreground">{item.detail}</p>
        )}

        {percent !== null && item.state !== "failed" && (
          <Progress className="mt-1.5 h-1" value={percent} />
        )}

        {item.error && <p className="mt-1 text-[11px] text-destructive">{item.error}</p>}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {item.retryable && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onRetry(item)}
          >
            <RotateCcw className="size-3.5" aria-hidden />
            {item.source === "download" && item.state === "waiting" ? "继续" : "重试"}
          </Button>
        )}
        {item.cancelable && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={`取消 ${item.title}`}
            disabled={busy}
            onClick={() => onCancel(item)}
          >
            <X className="size-3.5" aria-hidden />
            取消
          </Button>
        )}
      </div>
    </li>
  );
}

function GroupCard({
  group,
  open,
  busy,
  onToggle,
  onCancel,
  onRetry,
}: {
  group: TaskGroupDTO;
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  onCancel: (item: TaskItemDTO) => void;
  onRetry: (item: TaskItemDTO) => void;
}) {
  const Icon = SOURCE_ICON[group.source];

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />

        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium">{group.title}</p>
          <p className="text-[11px] text-muted-foreground">{group.summary}</p>
        </div>

        {group.failed > 0 && (
          <span className="shrink-0 rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold text-destructive">
            {group.failed} 失败
          </span>
        )}

        <ChevronRight
          className={
            "size-4 shrink-0 text-muted-foreground transition-transform duration-150 " +
            (open ? "rotate-90" : "")
          }
          aria-hidden
        />
      </button>

      {open && (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {group.items.map((item) => (
              <TaskRow
                key={`${item.source}-${item.id}`}
                item={item}
                busy={busy}
                onCancel={onCancel}
                onRetry={onRetry}
              />
            ))}
          </ul>
          {group.truncated && (
            <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
              队列里还有更多任务，这里只显示最近 {group.items.length} 条。
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** 顶部一句话汇总；全空闲时给正向反馈而不是「0 个」。 */
function summaryLine(running: number, waiting: number, failed: number): string {
  const parts: string[] = [];
  if (running > 0) {
    parts.push(`${running} 个进行中`);
  }
  if (waiting > 0) {
    parts.push(`${waiting} 个排队`);
  }
  if (failed > 0) {
    parts.push(`${failed} 个失败待处理`);
  }
  return parts.length > 0 ? parts.join(" · ") : "当前没有正在运行的任务";
}

/**
 * 任务中心（迭代 28 / D-084）。
 *
 * 只展示「进行中 / 排队 / 失败待处理」：已完成的历史留在采集页与设置页，
 * 这里要回答的是「现在在跑什么、还要多久、卡没卡」。
 * 分组可折叠，分析任务队列动辄上百条，默认只展开有失败或有少量运行中的组。
 */
export function TaskCenterView() {
  const query = useTasks();
  const { cancel, retry } = useTaskActions();
  // 用户点过之后以手动状态为准；没点过按数据量给默认展开。
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  const data = query.data;
  const groups = data?.groups ?? [];
  const busy = cancel.isPending || retry.isPending;
  const actionError = cancel.error ?? retry.error;

  const isOpen = (group: TaskGroupDTO) =>
    overrides[group.source] ?? (group.failed > 0 || (group.running > 0 && group.items.length <= 30));

  const handleCancel = (item: TaskItemDTO) => cancel.mutate({ source: item.source, id: item.id });
  const handleRetry = (item: TaskItemDTO) => retry.mutate({ source: item.source, id: item.id });

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-4 border-b border-border bg-background/85 px-5 py-3 backdrop-blur-sm">
        <div className="min-w-0 flex-1">
          <h1 className="text-[15px] font-semibold tracking-tight">任务中心</h1>
          <p className="text-[11px] text-muted-foreground">
            {query.isLoading && "连接服务端…"}
            {query.isError && <span className="text-destructive">读取任务失败</span>}
            {data && summaryLine(data.running, data.waiting, data.failed)}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw
            className={"size-3.5 " + (query.isFetching ? "animate-spin" : "")}
            aria-hidden
          />
          刷新
        </Button>
      </header>

      {actionError && (
        <p className="shrink-0 px-5 pt-3 text-[11px] text-destructive">
          {describeError(actionError)}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {query.isError && (
          <p className="text-[11px] text-destructive">{describeError(query.error)}</p>
        )}

        {data && groups.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-muted">
              <CheckCircle2 className="size-6 text-emerald-500" aria-hidden />
            </div>
            <div>
              <p className="text-sm font-medium">当前没有正在运行的任务</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                视频下载、文件夹扫描、素材分析、模型与工具安装都会实时出现在这里。
              </p>
            </div>
          </div>
        )}

        {groups.length > 0 && (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <GroupCard
                key={group.source}
                group={group}
                open={isOpen(group)}
                busy={busy}
                onToggle={() =>
                  setOverrides((prev) => ({ ...prev, [group.source]: !isOpen(group) }))
                }
                onCancel={handleCancel}
                onRetry={handleRetry}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
