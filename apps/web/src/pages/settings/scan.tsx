import { translate } from "@/i18n";
import { useState } from "react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { cn } from "cn";
import { writeLocalPreference } from "@/lib/localPreferences";
import { settingBool, settingValue, type SettingKey } from "./defaults";
import { useSettings, useUpdateSettings } from "./useSettings";

const MODE_KEY: SettingKey = "scan.default_mode";
const MIRROR_KEY: SettingKey = "scan.mirror_folders";
const MAX_SIZE_KEY: SettingKey = "scan.max_file_size_mb";

const MODE_OPTIONS: ReadonlyArray<{
  value: "index" | "copy";
  label: string;
  hint: string;
}> = [
  {
    value: "index",
    label: translate("原地索引"),
    hint: translate("文件留在原处，只登记路径与元数据（默认）"),
  },
  {
    value: "copy",
    label: translate("复制进库"),
    hint: translate("在库内 assets/ 存一份副本，源文件保留"),
  },
];

/**
 * 设置页「扫描策略」：默认导入方式、镜像文件夹、单文件准入上限。
 *
 * 两个落点要分清：
 * - 侧栏「添加文件夹索引 / 复制到资源库」是**单次操作**，每次都由用户当场选，
 *   不受这里影响（也不该受影响：选错一次只影响这一次）；
 * - 这里的默认值只作用于**没给用户选的机会**的入口：托盘「添加素材」、
 *   系统级添加文件夹。
 *
 * 单文件上限写进服务端 scanner 的进程级原子变量，保存后立即对下一次扫描 /
 * watcher 生效；正在进行的扫描按开始时读到的值跑完。
 */
export function ScanSettings() {
  const settingsQuery = useSettings();
  const update = useUpdateSettings();
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);

  const values = settingsQuery.data?.values;
  const rawMode = settingValue(values, MODE_KEY);
  const mode = rawMode === "copy" ? "copy" : "index";
  const mirror = settingBool(values, MIRROR_KEY);
  const serverSize = settingValue(values, MAX_SIZE_KEY);
  const size = sizeDraft ?? serverSize;
  const sizeDirty = sizeDraft !== null && sizeDraft.trim() !== serverSize;

  const pickMode = (next: "index" | "copy") => {
    if (next === mode) {
      return;
    }
    update.mutate(
      { [MODE_KEY]: next },
      {
        onSuccess: () => {
          writeLocalPreference("scan.default_mode", next);
          toast.add({
            title: translate("默认导入方式已更新"),
            description:
              next === "copy"
                ? translate("之后经托盘添加的文件夹会复制进库，源文件保留")
                : translate("之后经托盘添加的文件夹会原地索引，不占用额外空间"),
            type: "success",
          });
        },
      },
    );
  };

  const toggleMirror = () => {
    const next = mirror ? "false" : "true";
    update.mutate(
      { [MIRROR_KEY]: next },
      { onSuccess: () => writeLocalPreference("scan.mirror_folders", next) },
    );
  };

  const saveSize = () => {
    const trimmed = size.trim();
    const mb = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(mb) || mb < 100 || mb > 8192) {
      toast.add({
        title: translate("单文件上限无效"),
        description: translate("请输入 100 到 8192 之间的整数（单位 MB）"),
        type: "error",
      });
      return;
    }
    update.mutate(
      { [MAX_SIZE_KEY]: trimmed },
      {
        onSuccess: () => {
          setSizeDraft(null);
          toast.add({
            title: translate("单文件上限已更新"),
            description: translate("超过 {{p0}} MB 的文件将被跳过；正在进行的扫描不受影响", { p0: mb }),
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
          <p className="text-xs font-medium text-foreground">{translate("默认导入方式")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}{translate("侧栏的「添加文件夹索引 / 复制到资源库」每次都单独选，不受这里影响。这项只决定")}{" "}<span className="text-foreground"> {" "}{translate("托盘「添加素材」")}</span>
            {" "}{translate("等没有选择机会的入口怎么处理。")}{" "}</p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {MODE_OPTIONS.map((option) => {
            const selected = option.value === mode;
            return (
              <button
                key={option.value}
                type="button"
                disabled={update.isPending}
                aria-pressed={selected}
                onClick={() => pickMode(option.value)}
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
        <p className="text-[11px] leading-5 text-muted-foreground">
          {" "}{translate("不提供「移动进库」作为默认：那会在你随手拖一个文件夹时删掉源文件。 需要移动时请在单次操作里明确选择。")}{" "}</p>
      </section>

      <div className="space-y-2.5 border-t border-border/70 pt-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-foreground">{translate("按源目录层级建文件夹")}</p>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {" "}{translate("复制进库时，按源目录结构在库里同步建同名文件夹并把素材挂进去。 原地索引不适用——那类素材的层级本来就由监控目录表达。")}{" "}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={mirror}
            aria-label={translate("按源目录层级建文件夹")}
            disabled={update.isPending || mode !== "copy"}
            onClick={toggleMirror}
            title={mode !== "copy" ? translate("仅「复制进库」时生效") : undefined}
            className={cn(
              "relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-40",
              mirror && mode === "copy"
                ? "border-primary/60 bg-primary/70"
                : "border-border bg-muted",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 size-3.5 rounded-full bg-background shadow-sm transition-all",
                mirror && mode === "copy" ? "left-[18px]" : "left-0.5",
              )}
            />
          </button>
        </div>
        {mode !== "copy" && (
          <p className="text-[11px] text-muted-foreground">
            {" "}{translate("当前默认方式为「原地索引」，这一项暂不生效。")}{" "}</p>
        )}
      </div>

      <div className="space-y-2.5 border-t border-border/70 pt-5">
        <div>
          <p className="text-xs font-medium text-foreground">{translate("单文件上限")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}{translate("超过上限的文件在扫描时直接跳过并计入「跳过」，不会中断整次扫描。 调大能收进更大的视频，但缩略图 / 哈希的耗时和内存占用也随之上升。")}{" "}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={100}
            max={8192}
            step={1}
            value={size}
            onChange={(event) => setSizeDraft(event.target.value)}
            disabled={update.isPending}
            className="w-24 rounded-md border border-border bg-background px-3 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            aria-label={translate("单文件上限（MB）")}
          />
          <span className="text-[11px] text-muted-foreground">{translate("MB，100 – 8192，默认 4096")}</span>
          <Button size="sm" disabled={!sizeDirty || update.isPending} onClick={saveSize}>
            {update.isPending ? translate("保存中…") : translate("保存")}
          </Button>
          {sizeDirty && (
            <Button size="sm" variant="outline" onClick={() => setSizeDraft(null)}>
              {" "}{translate("撤销")}{" "}</Button>
          )}
        </div>
        <p className="text-[11px] leading-5 text-muted-foreground">
          {" "}{translate("监控目录里新出现的文件也按这个上限判定；改动对下一次扫描 / 监听生效。")}{" "}</p>
      </div>

      {settingsQuery.isError && (
        <p className="text-[11px] text-destructive">{translate("读取偏好失败，当前显示的是内置默认值。")}</p>
      )}
    </div>
  );
}

export default ScanSettings;
