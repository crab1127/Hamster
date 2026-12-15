import { translate } from "@/i18n";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { collectApi } from "@/api/assets";
import type { CollectQuality, CollectStatusDTO } from "@/api/types";
import { cn } from "cn";
import { describeError } from "@/lib/errors";
import { settingValue, type SettingKey } from "./defaults";
import { useSettings, useUpdateSettings } from "./useSettings";

const QUALITY_KEY: SettingKey = "collect.default_quality";
const CONCURRENCY_KEY: SettingKey = "collect.max_concurrent";

const QUALITY_OPTIONS: ReadonlyArray<{ value: CollectQuality; label: string; hint: string }> = [
  { value: "best", label: translate("最高可用"), hint: translate("让 yt-dlp 选源里最好的一档（默认）") },
  { value: "p1080", label: "1080P", hint: translate("优先 1080P，不足时降档") },
  { value: "p720", label: "720P", hint: translate("优先 720P，省带宽与空间") },
  { value: "audio", label: translate("仅音频"), hint: translate("只拉音轨，需要 ffmpeg") },
];

/**
 * 设置页「采集默认」：画质与并发。
 *
 * 画质由采集页发起解析 / 下载时读取；并发写入服务端后通过 semaphore 的
 * add_permits / forget_permits 立即生效——已经在跑的任务不会被打断，
 * 新任务按新上限排队。这里额外展示服务端状态，便于确认改动真的落地。
 */
export function CollectSettings() {
  const settingsQuery = useSettings();
  const update = useUpdateSettings();
  const statusQuery = useQuery<CollectStatusDTO>({
    queryKey: ["collect", "status"],
    queryFn: collectApi.status,
    staleTime: 30_000,
  });
  const [draft, setDraft] = useState<string | null>(null);

  const values = settingsQuery.data?.values;
  const rawQuality = settingValue(values, QUALITY_KEY);
  const quality = QUALITY_OPTIONS.find((option) => option.value === rawQuality)?.value ?? "best";
  const serverConcurrency = settingValue(values, CONCURRENCY_KEY);
  const concurrency = draft ?? serverConcurrency;
  const dirty = draft !== null && draft !== serverConcurrency;

  const saveConcurrency = () => {
    const trimmed = concurrency.trim();
    const limit = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(limit) || limit < 1 || limit > 32) {
      toast.add({
        title: translate("并发数无效"),
        description: translate("请输入 1 到 32 之间的整数"),
        type: "error",
      });
      return;
    }
    update.mutate(
      { [CONCURRENCY_KEY]: trimmed },
      {
        onSuccess: () => {
          setDraft(null);
          void statusQuery.refetch();
          toast.add({
            title: translate("并发上限已更新"),
            description: translate("新任务立即按新上限排队；正在下载的任务不受影响"),
            type: "success",
          });
        },
      },
    );
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-2.5">
        <div>
          <p className="text-xs font-medium text-foreground">{translate("默认下载画质")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}{translate("采集页解析链接时使用的画质。解析后仍可在格式列表里逐条改选，不影响已创建的任务。")}{" "}</p>
        </div>
        <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
          {QUALITY_OPTIONS.map((option) => {
            const selected = option.value === quality;
            return (
              <button
                key={option.value}
                type="button"
                disabled={update.isPending}
                aria-pressed={selected}
                onClick={() => update.mutate({ [QUALITY_KEY]: option.value })}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-60",
                  selected
                    ? "border-primary/60 bg-primary/10 text-primary"
                    : "border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground",
                )}
              >
                <span className="text-xs font-medium">{option.label}</span>
                <span className="text-[10px] leading-4 text-muted-foreground">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="border-t border-border/70 pt-5 space-y-2.5">
        <div>
          <p className="text-xs font-medium text-foreground">{translate("同时下载任务数")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}{translate("采集下载是长任务且吃带宽，超过上限的任务排队等待。调低不会中断已开始的任务， 等它们结束后自然收敛到新上限。")}{" "}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={1}
            max={32}
            step={1}
            value={concurrency}
            onChange={(event) => setDraft(event.target.value)}
            disabled={update.isPending}
            className="w-24 rounded-md border border-border bg-background px-3 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            aria-label={translate("同时下载任务数")}
          />
          <span className="text-[11px] text-muted-foreground">{translate("1 – 32，默认 8")}</span>
          <Button size="sm" disabled={!dirty || update.isPending} onClick={saveConcurrency}>
            {update.isPending ? translate("保存中…") : translate("保存")}
          </Button>
          {dirty && (
            <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
              {" "}{translate("撤销")}{" "}</Button>
          )}
        </div>
      </div>

      <div className="border-t border-border/70 pt-5">
        <div className="rounded-xl border border-border/70 bg-card px-4 py-3 text-xs shadow-sm">
          <p className="font-medium text-foreground">{translate("服务端当前状态")}</p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11px]">
            <dt className="text-muted-foreground">{translate("实际并发上限")}</dt>
            <dd className="font-mono text-foreground">
              {statusQuery.data?.max_concurrent ?? "—"}
            </dd>
            <dt className="text-muted-foreground">{translate("下载目录")}</dt>
            <dd className="break-all font-mono text-foreground">
              {statusQuery.data?.download_dir || translate("未设置默认库")}
            </dd>
            <dt className="text-muted-foreground">yt-dlp</dt>
            <dd className="text-foreground">
              {statusQuery.data?.ready
                ? statusQuery.data.ytdlp_version ?? translate("已安装")
                : translate("未安装（去「外部工具」下载）")}
            </dd>
          </dl>
          {statusQuery.isError && (
            <p className="mt-2 text-[11px] text-destructive">
              {" "}{translate("状态读取失败：")}{describeError(statusQuery.error)}
            </p>
          )}
        </div>
      </div>

      {settingsQuery.isError && (
        <p className="text-[11px] text-destructive">{translate("读取偏好失败，当前显示的是内置默认值。")}</p>
      )}
    </div>
  );
}

export default CollectSettings;
