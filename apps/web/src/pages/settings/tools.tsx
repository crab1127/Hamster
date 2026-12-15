import { translate } from "@/i18n";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@hdm/ui/components/button";
import { Progress } from "@hdm/ui/components/progress";
import { toolsApi } from "@/api/assets";
import type { ToolOrigin, ToolReleaseDTO, ToolStatusDTO } from "@/api/types";
import { describeError } from "@/lib/errors";
import { isNewerVersion } from "@/lib/version";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

const ORIGIN_LABEL: Record<ToolOrigin, string> = {
  managed: translate("应用内副本"),
  sidecar: translate("随程序附带"),
  path: translate("系统 PATH"),
  override: translate("环境变量指定"),
};

const ORIGIN_HINT: Record<ToolOrigin, string> = {
  managed: translate("由本应用下载，可随时删除；删除后回落到系统里的版本。"),
  sidecar: translate("程序目录 sidecars/ 下的文件，本页不会删除它。"),
  path: translate("系统里已安装的版本；想用应用内下载的副本可点「安装到本地」。"),
  override: translate("由 MEDIAFORGE_FFMPEG 显式指定，优先级最高。"),
};

function isBusy(tool: ToolStatusDTO): boolean {
  return (
    tool.state === "downloading" ||
    tool.state === "extracting" ||
    tool.state === "verifying"
  );
}

function stateLabel(tool: ToolStatusDTO): string {
  switch (tool.state) {
    case "not_installed":
      return translate("未安装");
    case "downloading":
      return translate("下载中 {{p0}}%", { p0: Math.round(tool.progress * 100) });
    case "extracting":
      return translate("解压中");
    case "verifying":
      return translate("校验中");
    case "ready":
      return translate("已就绪");
    case "failed":
      return translate("失败");
    case "cancelled":
      return translate("已取消");
    default:
      return tool.state;
  }
}

/**
 * 设置页「外部工具」：ffmpeg / yt-dlp / whisper.cpp 的下载与更新（D-060 / D-069）。
 * 状态接口纯本地、秒回；「检查更新」单独点，只在那时联网。
 */
export function ToolsSettings() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [proxyDraft, setProxyDraft] = useState<string | null>(null);
  const [checked, setChecked] = useState<Record<string, ToolReleaseDTO>>({});

  const listQuery = useQuery({
    queryKey: ["tools"],
    queryFn: toolsApi.list,
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      return rows.some(isBusy) ? 800 : false;
    },
  });

  const prefsQuery = useQuery({
    queryKey: ["tools", "preferences"],
    queryFn: toolsApi.preferences,
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["tools"] });
  };

  const patchPrefs = useMutation({
    mutationFn: toolsApi.updatePreferences,
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ["tools", "preferences"] });
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const install = useMutation({
    mutationFn: (id: string) => toolsApi.install(id),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => toolsApi.cancel(id),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const uninstall = useMutation({
    mutationFn: (id: string) => toolsApi.uninstall(id),
    onSuccess: async (_data, id) => {
      setError(null);
      setChecked((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const check = useMutation({
    mutationFn: (id: string) => toolsApi.latest(id),
    onSuccess: (release, id) => {
      setError(null);
      setChecked((current) => ({ ...current, [id]: release }));
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const tools = listQuery.data ?? [];
  const proxy = prefsQuery.data?.github_proxy ?? "";
  // 不把服务端值同步进 state：草稿为空就显示服务端值，避免 effect 里 setState 再渲染一轮。
  const proxyValue = proxyDraft ?? proxy;

  return (
    <div className="space-y-5 px-5 py-5">
      <div className="space-y-2">
        <div className="flex max-w-xl items-center gap-2">
          <input
            value={proxyValue}
            onChange={(event) => setProxyDraft(event.target.value)}
            aria-label={translate("GitHub 加速前缀")}
            placeholder={translate("GitHub 加速前缀，留空则直连（如 https://gh-proxy.com）")}
            className="h-8 min-w-0 flex-1 border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={
              patchPrefs.isPending ||
              proxyValue.trim().replace(/\/+$/, "") === proxy
            }
            onClick={() => patchPrefs.mutate({ github_proxy: proxyValue.trim() })}
          >
            {" "}{translate("保存")}{" "}</Button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {" "}{translate("加速前缀只作用于 github.com 地址（yt-dlp / aria2-next / whisper 的安装包走这里）；ffmpeg 从上游直连下载。")}{" "}</p>
      </div>

      {error && <p className="text-[11px] text-destructive">{error}</p>}
      {listQuery.isLoading && (
        <p className="text-[11px] text-muted-foreground">{translate("读取工具状态…")}</p>
      )}
      {listQuery.error && (
        <p className="text-[11px] text-destructive">{describeError(listQuery.error)}</p>
      )}

      <ul className="space-y-3">
        {tools.map((tool) => {
          const busy = isBusy(tool);
          const managed = tool.origin === "managed";
          const release = checked[tool.id];
          const outdated =
            Boolean(release?.version) &&
            Boolean(tool.installed_version) &&
            isNewerVersion(release.version, tool.installed_version ?? "");
          const upToDate = Boolean(release) && !outdated;

          return (
            <li
              key={tool.id}
              className="rounded-xl border border-border/70 bg-card px-4 py-3 text-xs shadow-sm"
              data-testid={`tool-${tool.id}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">
                    {tool.name}
                    {tool.installed_version && (
                      <span className="ml-2 font-normal tabular-nums text-muted-foreground">
                        {tool.installed_version}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {tool.origin ? ORIGIN_LABEL[tool.origin] : translate("未找到可执行文件")}
                    {release && translate(" · 上游最新 {{p0}}", { p0: release.version })}
                    {release && release.size_bytes > 0 && `（${formatBytes(release.size_bytes)}）`}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {tool.description}
                    {tool.license ? ` · ${tool.license}` : ""}
                    {(tool.id === "aria2-next" || tool.id === "gallery-dl") && tool.homepage ? (
                      <>
                        {" · "}
                        <a
                          href={tool.homepage}
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-2 hover:text-foreground"
                        >
                          {" "}{translate("源码")}{" "}</a>
                      </>
                    ) : null}
                  </p>
                  {tool.installed_path && (
                    <p
                      className="mt-1 truncate text-[11px] text-muted-foreground"
                      title={tool.installed_path}
                    >
                      {tool.installed_path}
                    </p>
                  )}
                  {tool.origin && (
                    <p className="mt-1 text-[11px] text-muted-foreground/80">
                      {ORIGIN_HINT[tool.origin]}
                    </p>
                  )}
                  {tool.support_note && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {tool.support_note}
                    </p>
                  )}
                </div>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {stateLabel(tool)}
                </span>
              </div>

              {busy && (
                <div className="mt-2 space-y-1">
                  <Progress value={Math.round(tool.progress * 100)} />
                  {tool.bytes_total > 0 && (
                    <p className="text-[11px] text-muted-foreground">
                      {formatBytes(tool.bytes_downloaded)} / {formatBytes(tool.bytes_total)}
                    </p>
                  )}
                </div>
              )}
              {tool.error && (
                <p className="mt-1 text-[11px] text-destructive">{tool.error}</p>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {busy && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cancel.isPending}
                    onClick={() => cancel.mutate(tool.id)}
                  >
                    {" "}{translate("取消")}{" "}</Button>
                )}

                {!busy && tool.supported && (
                  <Button
                    size="sm"
                    disabled={install.isPending}
                    onClick={() => install.mutate(tool.id)}
                  >
                    {tool.state === "not_installed"
                      ? translate("下载")
                      : managed
                        ? outdated
                          ? translate("更新到 {{p0}}", { p0: release?.version })
                          : translate("重新安装")
                        : translate("安装到本地")}
                  </Button>
                )}

                {!busy && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={check.isPending}
                    onClick={() => check.mutate(tool.id)}
                  >
                    {check.isPending && check.variables === tool.id
                      ? translate("检查中…")
                      : translate("检查更新")}
                  </Button>
                )}

                {upToDate && !busy && (
                  <span className="text-[11px] text-muted-foreground">
                    {tool.installed_version ? translate("已是最新") : translate("上游最新 {{p0}}", { p0: release?.version })}
                  </span>
                )}

                {managed && !busy && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    disabled={uninstall.isPending}
                    onClick={() => uninstall.mutate(tool.id)}
                  >
                    {" "}{translate("删除")}{" "}</Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default ToolsSettings;
