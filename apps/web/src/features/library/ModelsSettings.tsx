import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@hdm/ui/components/button";
import { Progress } from "@hdm/ui/components/progress";
import { modelsApi } from "@/api/assets";
import type { DownloadSource, ModelStatusDTO } from "@/api/types";
import { describeError } from "@/lib/errors";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function stateLabel(model: ModelStatusDTO): string {
  switch (model.state) {
    case "not_installed":
      return "未安装";
    case "downloading":
      return `下载中 ${Math.round(model.progress * 100)}%`;
    case "verifying":
      return "校验中";
    case "ready":
      return model.enabled ? "已启用" : "已安装";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
    default:
      return model.state;
  }
}

/**
 * 设置页「模型管理」：官方/国内源、安装/启用/卸载。
 * Ready = 文件校验通过（D-056）；本轮不跑推理烟测。
 */
export function ModelsSettings() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [baseDraft, setBaseDraft] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["models"],
    queryFn: modelsApi.list,
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      return rows.some((m) => m.state === "downloading" || m.state === "verifying")
        ? 800
        : false;
    },
  });

  const prefsQuery = useQuery({
    queryKey: ["models", "preferences"],
    queryFn: modelsApi.preferences,
  });

  useEffect(() => {
    if (prefsQuery.data && baseDraft === null) {
      setBaseDraft(prefsQuery.data.domestic_base);
    }
  }, [prefsQuery.data, baseDraft]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["models"] });
  };

  const patchPrefs = useMutation({
    mutationFn: modelsApi.updatePreferences,
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const install = useMutation({
    mutationFn: (id: string) => modelsApi.install(id),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => modelsApi.cancel(id),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const uninstall = useMutation({
    mutationFn: (id: string) => modelsApi.uninstall(id),
    onSuccess: async () => {
      setError(null);
      await refresh();
    },
    onError: (cause) => setError(describeError(cause)),
  });

  const source: DownloadSource = prefsQuery.data?.source ?? "domestic";
  const models = listQuery.data ?? [];

  return (
    <div className="space-y-5 px-5 py-5">
      <div className="space-y-2">
        <p className="text-[11px] text-muted-foreground">
          模型按需下载到本机数据目录；安装完成以文件校验为准。语义搜索与合集 AI
          将在后续迭代接入已启用的模型。
        </p>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-muted-foreground">下载源</span>
          <label className="flex items-center gap-1.5">
            <input
              type="radio"
              name="model-source"
              checked={source === "domestic"}
              disabled={patchPrefs.isPending}
              onChange={() => patchPrefs.mutate({ source: "domestic" })}
            />
            国内
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="radio"
              name="model-source"
              checked={source === "official"}
              disabled={patchPrefs.isPending}
              onChange={() => patchPrefs.mutate({ source: "official" })}
            />
            官方
          </label>
        </div>
        {source === "domestic" && (
          <div className="flex max-w-xl items-center gap-2">
            <input
              value={baseDraft ?? ""}
              onChange={(event) => setBaseDraft(event.target.value)}
              aria-label="国内镜像基址"
              className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-card px-2.5 text-xs shadow-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={
                patchPrefs.isPending ||
                !baseDraft?.trim() ||
                baseDraft.trim() === prefsQuery.data?.domestic_base
              }
              onClick={() =>
                patchPrefs.mutate({ domestic_base: baseDraft?.trim() })
              }
            >
              保存基址
            </Button>
          </div>
        )}
      </div>

      {error && <p className="text-[11px] text-destructive">{error}</p>}
      {listQuery.isLoading && (
        <p className="text-[11px] text-muted-foreground">加载模型清单…</p>
      )}
      {listQuery.error && (
        <p className="text-[11px] text-destructive">{describeError(listQuery.error)}</p>
      )}

      <ul className="space-y-3">
        {models.map((model) => {
          const busy =
            model.state === "downloading" || model.state === "verifying";
          return (
            <li
              key={model.id}
              className="rounded-xl border border-border/70 bg-card px-4 py-3 text-xs shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{model.name}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {model.role} · {formatBytes(model.size_bytes)} ·{" "}
                    {model.license}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {model.description}
                  </p>
                </div>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {stateLabel(model)}
                </span>
              </div>

              {busy && (
                <div className="mt-2 space-y-1">
                  <Progress value={Math.round(model.progress * 100)} />
                </div>
              )}
              {model.error && (
                <p className="mt-1 text-[11px] text-destructive">{model.error}</p>
              )}

              <div className="mt-2 flex flex-wrap gap-1.5">
                {model.state !== "ready" && !busy && (
                  <Button
                    size="sm"
                    disabled={install.isPending}
                    onClick={() => install.mutate(model.id)}
                  >
                    安装
                  </Button>
                )}
                {busy && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cancel.isPending}
                    onClick={() => cancel.mutate(model.id)}
                  >
                    取消
                  </Button>
                )}
                {model.state === "ready" && !model.enabled && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={patchPrefs.isPending}
                    onClick={() =>
                      patchPrefs.mutate({ enable_model_id: model.id })
                    }
                  >
                    启用
                  </Button>
                )}
                {model.enabled && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={patchPrefs.isPending}
                    onClick={() =>
                      patchPrefs.mutate({ disable_role: model.role })
                    }
                  >
                    停用
                  </Button>
                )}
                {(model.state === "ready" ||
                  model.state === "failed" ||
                  model.state === "cancelled") && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    disabled={uninstall.isPending || busy}
                    onClick={() => uninstall.mutate(model.id)}
                  >
                    卸载
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
