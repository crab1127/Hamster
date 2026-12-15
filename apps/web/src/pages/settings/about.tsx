import { translate } from "@/i18n";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Copy,
  FolderOpen,
  Info,
  RefreshCw,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { systemApi } from "@/api/assets";
import { BrandLogo } from "@/components";
import { describeError } from "@/lib/errors";
import {
  formatMcpConfigSnippet,
  isAutostartEnabled,
  isDesktop,
  resolveExtensionDir,
  resolveMcpCommand,
  revealExtensionDir,
  setAutostartEnabled,
} from "@/lib/desktop";

const MCP_CONFIG_FALLBACK = formatMcpConfigSnippet("hdm-mcp");

/** 关于：服务端版本与连接状态，复用顶栏的 `["health"]` 查询。 */
export function AboutSettings() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: systemApi.health,
    staleTime: 30_000,
    retry: false,
  });
  const desktop = isDesktop();
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [mcpSnippet, setMcpSnippet] = useState(MCP_CONFIG_FALLBACK);
  const [mcpExists, setMcpExists] = useState<boolean | null>(null);
  const [extensionPath, setExtensionPath] = useState<string | null>(null);
  const [extensionExists, setExtensionExists] = useState<boolean | null>(null);

  useEffect(() => {
    if (!desktop) {
      return;
    }
    let alive = true;
    void isAutostartEnabled().then((enabled) => {
      if (alive) {
        setAutostart(enabled);
      }
    });
    void resolveMcpCommand().then((info) => {
      if (!alive || !info) {
        return;
      }
      setMcpSnippet(formatMcpConfigSnippet(info.path));
      setMcpExists(info.exists);
    });
    void resolveExtensionDir().then((info) => {
      if (!alive || !info) {
        return;
      }
      setExtensionPath(info.path);
      setExtensionExists(info.exists);
    });
    return () => {
      alive = false;
    };
  }, [desktop]);

  const connected = health.isSuccess;
  const rows: Array<{ label: string; value: string }> = [
    { label: translate("运行状态"), value: connected ? translate("服务端已连接") : translate("服务端未连接") },
    {
      label: translate("服务端版本"),
      value: health.data ? `v${health.data.version}` : "—",
    },
    {
      label: health.data?.status ? translate("健康状态") : translate("详情"),
      value: health.data?.status ?? (health.isError ? describeError(health.error) : translate("连接中…")),
    },
    { label: translate("运行模式"), value: desktop ? translate("桌面应用") : translate("浏览器 / 连接远程服务") },
  ];

  const toggleAutostart = async () => {
    if (!desktop || autostartBusy) {
      return;
    }
    const next = !autostart;
    setAutostartBusy(true);
    const ok = await setAutostartEnabled(next);
    setAutostartBusy(false);
    if (!ok) {
      toast.add({
        title: translate("无法更改开机自启"),
        description: translate("请确认当前运行在桌面应用内"),
        type: "error",
      });
      return;
    }
    setAutostart(next);
    toast.add({
      title: next ? translate("已开启开机自启") : translate("已关闭开机自启"),
      description: next
        ? translate("开机后只起后台服务与托盘，不自动弹出主窗口")
        : translate("下次开机将不再自动启动"),
      type: "success",
    });
  };

  const copyMcpConfig = async () => {
    try {
      await navigator.clipboard.writeText(mcpSnippet);
      toast.add({
        title: translate("已复制 MCP 配置"),
        description:
          mcpExists === false
            ? translate("已填入预期绝对路径；正式安装包或 pnpm prepare:bundle 后会带上 hdm-mcp")
            : translate("可直接粘贴到 Cursor / Claude Desktop 的 MCP 配置"),
        type: "success",
      });
    } catch {
      toast.add({
        title: translate("复制失败"),
        description: translate("请手动选中下方配置文本复制"),
        type: "error",
      });
    }
  };

  const openExtensionFolder = async () => {
    const ok = await revealExtensionDir();
    if (!ok) {
      toast.add({
        title: translate("无法打开扩展目录"),
        description: extensionExists
          ? translate("请确认当前运行在桌面应用内")
          : translate("安装包内尚无扩展；请用正式安装包或先 pnpm prepare:bundle"),
        type: "error",
      });
      return;
    }
    toast.add({
      title: translate("已打开扩展目录"),
      description: translate("在 Chrome / Edge 开启开发者模式 → 加载已解压的扩展程序 → 选中该文件夹"),
      type: "success",
    });
  };

  const copyExtensionPath = async () => {
    if (!extensionPath) {
      return;
    }
    try {
      await navigator.clipboard.writeText(extensionPath);
      toast.add({
        title: translate("已复制扩展路径"),
        description: translate("可在浏览器「加载已解压的扩展程序」时粘贴"),
        type: "success",
      });
    } catch {
      toast.add({
        title: translate("复制失败"),
        description: translate("请手动选中下方路径复制"),
        type: "error",
      });
    }
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <div className="flex items-center gap-3">
        <BrandLogo className="size-10 rounded-xl" />
        <div className="min-w-0">
          <p className="text-sm font-semibold tracking-tight text-foreground">HDM Assets</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{translate("本地素材库 · 采集、整理与预览")}</p>
        </div>
      </div>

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
              {connected ? translate("一切正常") : health.isPending ? translate("正在连接服务端…") : translate("连接异常")}
            </p>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {connected
                ? translate("本地服务正常响应，可正常使用全部功能。关闭主窗口后服务仍可常驻托盘。")
                : translate("桌面端会自动拉起本地服务；浏览器模式请确认 API 地址是否正确。")}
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
            {" "}{translate("重新检测")}{" "}</Button>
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

      {desktop && (
        <section className="space-y-2.5">
          <div>
            <p className="text-xs font-medium text-foreground">{translate("桌面常驻")}</p>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {" "}{translate("开机自启只拉起后台服务与托盘；需要界面时再点托盘或重新打开应用。")}{" "}</p>
          </div>
          <div className="flex items-center gap-3 rounded-xl border border-border/70 bg-card px-3.5 py-2.5 shadow-sm">
            <button
              type="button"
              role="switch"
              aria-checked={autostart}
              aria-label={translate("开机自启")}
              disabled={autostartBusy}
              onClick={() => void toggleAutostart()}
              className={cn(
                "flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-60",
                autostart ? "justify-end bg-primary" : "justify-start bg-muted-foreground/30",
              )}
            >
              <span className="flex size-4 items-center justify-center rounded-full bg-background text-primary shadow-sm">
                {autostart && <Check className="size-2.5" aria-hidden />}
              </span>
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-foreground">{translate("开机时启动后台服务")}</p>
              <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                {" "}{translate("带 `--background`，不弹出主窗口；浏览器扩展与 MCP 仍可连接。")}{" "}</p>
            </div>
            <span
              className={cn(
                "shrink-0 text-[10px]",
                autostart ? "text-primary" : "text-muted-foreground",
              )}
            >
              {autostart ? translate("已启用") : translate("已关闭")}
            </span>
          </div>
        </section>
      )}

      <section className="space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-foreground">{translate("Agent MCP（本机 stdio）")}</p>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {" "}{translate("桌面安装：`command` 用下方绝对路径（不要只写 hdm-mcp，除非已进 PATH）。 正式包会带上 hdm-mcp；服务未启动时会尝试拉起桌面宿主。 若服务端独立部署，Agent 改配 Streamable HTTP：")}{" "}{" "}
              <code className="text-[10px]">{"{ \"url\": \"http://host:port/mcp\" }"}</code>
              。
            </p>
            {desktop && mcpExists === false && (
              <p className="mt-1 text-[11px] leading-5 text-amber-700 dark:text-amber-400">
                {" "}{translate("同目录尚未找到 hdm-mcp，下方是预期路径；打包前会跑 `pnpm prepare:bundle`。")}{" "}</p>
            )}
          </div>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => void copyMcpConfig()}>
            <Copy className="size-3.5" aria-hidden />
            {" "}{translate("复制配置")}{" "}</Button>
        </div>
        <pre className="overflow-x-auto rounded-xl border border-border/70 bg-card px-4 py-3 text-[11px] leading-5 text-foreground shadow-sm">
          {mcpSnippet}
        </pre>
      </section>

      {desktop && (
        <section className="space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-foreground">{translate("浏览器扩展")}</p>
              <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                {" "}{translate("安装包内含未打包的 MV3 扩展目录。浏览器不能静默安装，需在 Chrome / Edge 开启开发者模式后「加载已解压的扩展程序」。")}{" "}</p>
              {extensionExists === false && (
                <p className="mt-1 text-[11px] leading-5 text-amber-700 dark:text-amber-400">
                  {" "}{translate("当前运行环境还没有扩展资源；请使用正式安装包或先 `pnpm prepare:bundle`。")}{" "}</p>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!extensionPath}
                onClick={() => void copyExtensionPath()}
              >
                <Copy className="size-3.5" aria-hidden />
                {" "}{translate("复制路径")}{" "}</Button>
              <Button
                size="sm"
                variant="outline"
                disabled={extensionExists !== true}
                onClick={() => void openExtensionFolder()}
              >
                <FolderOpen className="size-3.5" aria-hidden />
                {" "}{translate("打开目录")}{" "}</Button>
            </div>
          </div>
          {extensionPath && (
            <pre className="overflow-x-auto rounded-xl border border-border/70 bg-card px-4 py-3 text-[11px] leading-5 text-foreground shadow-sm">
              {extensionPath}
            </pre>
          )}
        </section>
      )}

      <section className="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/30 px-4 py-3.5">
        <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-[11px] leading-5 text-muted-foreground">
          {" "}{translate("偏好设置保存在应用数据目录里，随应用一起走；资源库各自独立，可整体搬迁。 更换或升级应用不会丢失这些设置。")}{" "}</p>
      </section>
    </div>
  );
}

export default AboutSettings;
