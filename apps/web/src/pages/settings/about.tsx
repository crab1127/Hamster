import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, Info, RefreshCw } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { systemApi } from "@/api/assets";
import { describeError } from "@/lib/errors";
import { isDesktop } from "@/lib/desktop";

/** 关于：服务端版本与连接状态，复用顶栏的 `["health"]` 查询。 */
export function AboutSettings() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: systemApi.health,
    staleTime: 30_000,
    retry: false,
  });

  const connected = health.isSuccess;
  const rows: Array<{ label: string; value: string }> = [
    { label: "运行状态", value: connected ? "服务端已连接" : "服务端未连接" },
    {
      label: "服务端版本",
      value: health.data ? `v${health.data.version}` : "—",
    },
    {
      label: health.data?.status ? "健康状态" : "详情",
      value: health.data?.status ?? (health.isError ? describeError(health.error) : "连接中…"),
    },
    { label: "运行模式", value: isDesktop() ? "桌面应用" : "浏览器 / 连接远程服务" },
  ];

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-3">
        <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-card px-4 py-3.5 shadow-sm">
          <span
            className={
              "flex size-9 shrink-0 items-center justify-center rounded-lg " +
              (connected ? "bg-emerald-500/10 text-emerald-600" : "bg-destructive/10 text-destructive")
            }
          >
            {connected ? (
              <CheckCircle2 className="size-5" aria-hidden />
            ) : (
              <CircleAlert className="size-5" aria-hidden />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-foreground">
              {connected ? "一切正常" : health.isPending ? "正在连接服务端…" : "连接异常"}
            </p>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {connected
                ? "本地服务正常响应，可正常使用全部功能。"
                : "桌面端会自动拉起本地服务；浏览器模式请确认 API 地址是否正确。"}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={health.isFetching}
            onClick={() => void health.refetch()}
          >
            <RefreshCw className={"size-3.5 " + (health.isFetching ? "animate-spin" : "")} aria-hidden />
            重新检测
          </Button>
        </div>

        <dl className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
          {rows.map((row) => (
            <div
              key={row.label}
              className="flex items-center justify-between gap-4 border-b border-border/70 px-4 py-2.5 text-xs last:border-b-0"
            >
              <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 truncate text-right font-medium text-foreground" title={row.value}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/30 px-4 py-3.5">
        <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-[11px] leading-5 text-muted-foreground">
          偏好设置保存在应用数据目录里，随应用一起走；资源库各自独立，可整体搬迁。
          更换或升级应用不会丢失这些设置。
        </p>
      </section>
    </div>
  );
}

export default AboutSettings;
