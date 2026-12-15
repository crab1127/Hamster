import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "@hdm/i18n/react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { assetsApi } from "@/api/assets";
import type { ScanFilterResponse } from "@/api/types";
import { useWatchRoots } from "@assets/_/hooks";
import { describeError } from "@/lib/errors";

const QUERY_KEY = ["scan-filter"] as const;

/**
 * 导入过滤规则（迭代 34，迭代 35 改为唯一准入控制）：`.gitignore` 语法，
 * 一套规则对每个扫描根各自生效。
 *
 * 准入是 **default-allow**：没有扩展名白名单，一个文件能不能进素材库只看这份规则
 * （加内置规则、4GB 上限、无扩展名判定）。所以这里的文案必须讲清楚「不写就全收」，
 * 而不是像以前那样说成「排除某些路径」。
 *
 * 三个刻意保留的交互细节：
 * - 编辑值用 `draft ?? 服务端值` 派生，不在 effect 里同步 state（切视图不丢草稿）；
 * - 语法错误的行不阻断保存，只在下方列出「第 N 行」——用户可以先粘贴再逐行修；
 * - 「重新扫描」用当前监控目录，规则改完能当场验证。
 */
export function ScanFilterSettings() {
  const { t } = useTranslation("settings");
  const queryClient = useQueryClient();
  const filterQuery = useQuery<ScanFilterResponse>({
    queryKey: QUERY_KEY,
    queryFn: assetsApi.scanFilter,
    staleTime: 30_000,
  });
  const rootsQuery = useWatchRoots();
  const [draft, setDraft] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const serverContent = filterQuery.data?.content ?? "";
  const defaults = filterQuery.data?.defaults ?? "";
  // 警告来自服务端：GET 与 PUT 都会校验，所以重开设置页也能看到哪一行还没修好。
  const warnings = filterQuery.data?.warnings ?? [];
  const value = draft ?? serverContent;
  const dirty = draft !== null && draft !== serverContent;
  const roots = rootsQuery.data ?? [];

  const save = useMutation({
    mutationFn: (content: string) => assetsApi.updateScanFilter(content),
    onSuccess: (response) => {
      queryClient.setQueryData(QUERY_KEY, response);
      setDraft(null);
      toast.add({
        title: t("importFilter.savedTitle"),
        description:
          response.warnings.length > 0
            ? t("importFilter.savedWarnings", { count: response.warnings.length })
            : t("importFilter.savedDesc"),
        type: response.warnings.length > 0 ? "warning" : "success",
      });
    },
    onError: (cause) => {
      toast.add({ title: t("importFilter.saveFailed"), description: describeError(cause), type: "error" });
    },
  });

  const rescan = useMutation({
    mutationFn: (paths: string[]) => assetsApi.scan(paths),
    onSuccess: () => {
      toast.add({
        title: t("importFilter.rescanStarted"),
        description: t("importFilter.rescanStartedDesc"),
        type: "success",
      });
    },
    onError: (cause) => {
      toast.add({ title: t("importFilter.rescanFailed"), description: describeError(cause), type: "error" });
    },
  });

  const applyDefaults = () => {
    if (!defaults) {
      return;
    }
    const base = value.trimEnd();
    setDraft(base ? `${base}\n\n${defaults}` : defaults);
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      setDraft(text);
      toast.add({
        title: t("importFilter.fileLoaded", { name: file.name }),
        description: t("importFilter.fileLoadedDesc"),
        type: "success",
      });
    } catch (cause) {
      toast.add({ title: t("importFilter.readFailed"), description: describeError(cause), type: "error" });
    }
  };

  return (
    <div className="space-y-4 px-5 py-5">
      <div className="space-y-1.5">
        <p className="text-[11px] text-muted-foreground">{t("importFilter.p1")}</p>
        <p className="text-[11px] text-muted-foreground">{t("importFilter.p2")}</p>
        <p className="text-[11px] text-muted-foreground">{t("importFilter.p3")}</p>
      </div>

      <div className="space-y-2">
        <textarea
          value={value}
          spellCheck={false}
          placeholder={"node_modules/\n.git/\n*.tmp"}
          onChange={(event) => setDraft(event.target.value)}
          disabled={filterQuery.isLoading}
          className="h-64 w-full resize-y rounded-md border border-border bg-background px-3 py-2 font-mono text-[11px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          aria-label={t("importFilter.aria")}
        />

        {warnings.length > 0 && (
          <ul className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px]">
            {warnings.map((warning) => (
              <li key={`${warning.line}-${warning.message}`} className="text-amber-700 dark:text-amber-300">
                {t("importFilter.warningLine", { line: warning.line, message: warning.message })}
              </li>
            ))}
          </ul>
        )}

        {filterQuery.isError && (
          <p className="text-[11px] text-destructive">
            {t("importFilter.loadFailed", { error: describeError(filterQuery.error) })}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!dirty || save.isPending}
            onClick={() => save.mutate(value)}
          >
            {save.isPending ? t("importFilter.saving") : t("importFilter.save")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={draft === null}
            onClick={() => setDraft(null)}
          >
            {t("importFilter.undo")}
          </Button>
          <Button size="sm" variant="outline" onClick={applyDefaults} disabled={!defaults}>
            {t("importFilter.insertDefaults")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
            {t("importFilter.importGitignore")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={roots.length === 0 || rescan.isPending}
            title={roots.length === 0 ? t("importFilter.rescanTitleNoRoots") : t("importFilter.rescanTitle")}
            onClick={() => rescan.mutate(roots.map((root) => root.path))}
          >
            {rescan.isPending ? t("importFilter.rescanning") : t("importFilter.rescan")}
          </Button>
          {dirty && <span className="text-[11px] text-muted-foreground">{t("importFilter.dirty")}</span>}
        </div>

        <input
          ref={fileInput}
          type="file"
          accept=".gitignore,text/plain"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              void importFile(file);
            }
            // 允许重复选同一个文件。
            event.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

export default ScanFilterSettings;
