import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
        title: "已保存过滤规则",
        description:
          response.warnings.length > 0
            ? `${response.warnings.length} 行语法错误已跳过，其余规则照常生效`
            : "之后的扫描与文件监控会按新规则跳过路径",
        type: response.warnings.length > 0 ? "warning" : "success",
      });
    },
    onError: (cause) => {
      toast.add({ title: "保存失败", description: describeError(cause), type: "error" });
    },
  });

  const rescan = useMutation({
    mutationFn: (paths: string[]) => assetsApi.scan(paths),
    onSuccess: () => {
      toast.add({
        title: "已开始重新扫描",
        description: "扫描在后台进行；已入库的素材不会因规则变化被删除",
        type: "success",
      });
    },
    onError: (cause) => {
      toast.add({ title: "重新扫描失败", description: describeError(cause), type: "error" });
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
        title: `已载入 ${file.name}`,
        description: "内容还在草稿里，确认无误后点「保存」",
        type: "success",
      });
    } catch (cause) {
      toast.add({ title: "读取文件失败", description: describeError(cause), type: "error" });
    }
  };

  return (
    <div className="space-y-4 px-5 py-5">
      <div className="space-y-1.5">
        <p className="text-[11px] text-muted-foreground">
          <span className="text-foreground">这是唯一的导入准入控制</span>
          ：没有扩展名白名单，只要不在这里排除就会被收录（图片、视频、音频、文档、
          <code className="font-mono">.sql</code> 之类都算）。按{" "}
          <code className="font-mono">.gitignore</code>{" "}
          语法写，命中的目录整棵子树跳过，既不进入遍历也不入库。规则相对每个扫描根解释，
          所以同一条 <code className="font-mono">node_modules/</code> 对{" "}
          <code className="font-mono">D:\</code> 与{" "}
          <code className="font-mono">D:\media</code> 都生效。
        </p>
        <p className="text-[11px] text-muted-foreground">
          <code className="font-mono">!</code> 取反只能救回同级路径，
          <span className="text-foreground">救不回被排除目录里的文件</span>（与 git 一致）。
          以 <code className="font-mono">.</code> 或 <code className="font-mono">~</code> 开头的文件、
          <code className="font-mono">Thumbs.db</code>{" "}
          等系统文件属于内置规则，始终跳过。没有扩展名的文件也会跳过（规则表达不了）。
          <span className="text-foreground"> 已入库的素材不受影响</span>，需要清理请到回收站。
        </p>
        <p className="text-[11px] text-muted-foreground">
          <span className="text-foreground">扫描系统盘前先看一眼默认规则</span>
          ：「插入默认规则」覆盖了 Windows 目录、程序文件、编译产物、日志与库文件；
          清空规则等于全盘全收。
        </p>
      </div>

      <div className="space-y-2">
        <textarea
          value={value}
          spellCheck={false}
          placeholder={"node_modules/\n.git/\n*.tmp"}
          onChange={(event) => setDraft(event.target.value)}
          disabled={filterQuery.isLoading}
          className="h-64 w-full resize-y rounded-md border border-border bg-background px-3 py-2 font-mono text-[11px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          aria-label="导入过滤规则"
        />

        {warnings.length > 0 && (
          <ul className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px]">
            {warnings.map((warning) => (
              <li key={`${warning.line}-${warning.message}`} className="text-amber-700 dark:text-amber-300">
                第 {warning.line} 行：{warning.message}（该行已跳过）
              </li>
            ))}
          </ul>
        )}

        {filterQuery.isError && (
          <p className="text-[11px] text-destructive">
            读取规则失败：{describeError(filterQuery.error)}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!dirty || save.isPending}
            onClick={() => save.mutate(value)}
          >
            {save.isPending ? "保存中…" : "保存"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={draft === null}
            onClick={() => setDraft(null)}
          >
            撤销修改
          </Button>
          <Button size="sm" variant="outline" onClick={applyDefaults} disabled={!defaults}>
            插入默认规则
          </Button>
          <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
            导入 .gitignore
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={roots.length === 0 || rescan.isPending}
            title={roots.length === 0 ? "先添加监控目录" : "按当前规则重扫监控目录"}
            onClick={() => rescan.mutate(roots.map((root) => root.path))}
          >
            {rescan.isPending ? "已提交…" : "重新扫描监控目录"}
          </Button>
          {dirty && <span className="text-[11px] text-muted-foreground">有未保存的修改</span>}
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
