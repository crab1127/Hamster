import { translate } from "@/i18n";
import { useState, type ReactNode } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import {
  Database,
  FolderInput,
  FolderPlus,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { LibrarySplash } from "@/components/LibrarySplash";
import { BrandLogo, WindowControls } from "@/components";
import { useLibraries } from "@/api/useCurrentLibrary";
import { isDesktop } from "@/lib/desktop";
import { describeError } from "@/lib/errors";
import { createLibrary, folderName, resolveLibraryRoot } from "@/lib/librarySetup";
import { rootQueryClient } from "@/lib/queryClient";

/**
 * `/init` —— 一个资源库都没有时的首次引导（迭代 43 补）。
 *
 * 文件名的 `.@` 后缀表示**跳过全部祖先布局**（`routeGenerator.ts` 的 NO_LAYOUT_MARK），
 * 所以这里是全屏页：没有侧栏，也没有根布局带来的 `WindowControls`。而主窗口是
 * `decorations: false` 的无边框窗口 —— 拖拽条与最小化/关闭必须由本页自备，
 * 漏掉就是「关不掉、拖不动」。
 *
 * 为什么不在 `/library` 空态就地渲染：素材页要库 id 才进得去，而空态唯一能给的
 * 提示「去库切换器里新建」指向一个进不去的页面。独立一页才能放下建库 / 导入两个入口。
 *
 * 浏览器 / Docker 独立部署没有系统目录框：用手填服务端本机（或容器内）绝对路径。
 */
export default function Init() {
  const query = useLibraries();
  const navigate = useNavigate();
  const desktop = isDesktop();

  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [busy, setBusy] = useState<"create" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const libraries = query.data?.libraries ?? [];

  /**
   * 「新建」与「导入」只差一个参数：导入不给用户填名称，库名以目录里已有的为准
   * （服务端会忽略传入的 name）。两条路都走同一个 `POST /api/libraries`。
   */
  const run = async (mode: "create" | "import") => {
    setError(null);
    const root = await resolveLibraryRoot(rootPath);
    if (!root) {
      setError(
        desktop
          ? translate("请选择或填写库目录")
          : translate("请填写服务端本机上的库目录绝对路径"),
      );
      return;
    }
    const label = mode === "import" ? folderName(root) : name.trim() || folderName(root);
    setBusy(mode);
    try {
      const library = await createLibrary(root, label);
      navigate(`/library/${encodeURIComponent(library.id)}/assets`, { replace: true });
    } catch (cause) {
      setError(describeError(cause));
      setBusy(null);
    }
  };

  if (query.isPending) {
    return (
      <Shell>
        <LibrarySplash message={translate("正在检查资源库…")} />
      </Shell>
    );
  }

  // 服务端没连上时不能引导建库（建了也必然失败），先把错误摆出来 + 重试。
  if (query.isError) {
    return (
      <Shell>
        <div className="w-full max-w-sm text-center">
          <p className="text-[13px] font-medium text-foreground">{translate("读不到资源库列表")}</p>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            {describeError(query.error)}
          </p>
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
            {" "}{translate("桌面端会自动拉起服务；浏览器模式请确认 API 地址是否正确。")}{" "}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => void rootQueryClient.invalidateQueries({ queryKey: ["libraries"] })}
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden />
            {" "}{translate("重试")}{" "}</Button>
        </div>
      </Shell>
    );
  }

  // 已有库还停在引导页（手敲地址、浏览器后退）就直接进库，别让人重复建。
  if (libraries.length > 0) {
    return <Navigate to="/library" replace />;
  }

  return (
    <Shell>
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary/12 text-primary">
          <Database className="size-5" aria-hidden />
        </div>

        <h1 className="mt-4 text-[17px] font-semibold text-foreground">{translate("添加你的第一个资源库")}</h1>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
          {" "}{translate("资源库就是一个目录：数据库、缩略图与托管素材都在里面。整个目录拷走或同步到别的机器，库就能跟着走。")}{" "}</p>

        <label
          className="mt-5 block text-[11px] font-medium text-muted-foreground"
          htmlFor="library-name"
        >
          {" "}{translate("库名称")}{" "}</label>
        <input
          id="library-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={translate("例如 工作素材")}
          className="mt-1.5 h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-[13px] text-foreground outline-none focus-visible:border-ring"
        />
        <p className="mt-1 text-[11px] text-muted-foreground">{translate("留空就用目录名。")}</p>

        <label
          className="mt-4 block text-[11px] font-medium text-muted-foreground"
          htmlFor="library-root"
        >
          {translate("库目录路径")}
        </label>
        <input
          id="library-root"
          value={rootPath}
          onChange={(event) => setRootPath(event.target.value)}
          placeholder={
            desktop
              ? translate("可留空，下一步用系统对话框选择")
              : translate("例如 /data/libraries/work 或 D:\\Libraries\\work")
          }
          className="mt-1.5 h-9 w-full rounded-lg border border-input bg-transparent px-2.5 font-mono text-[12px] text-foreground outline-none focus-visible:border-ring"
        />
        <p className="mt-1 text-[11px] text-muted-foreground">
          {desktop
            ? translate("桌面端也可不填，点击下方按钮用系统对话框选择目录。")
            : translate("填写运行 server 的机器（或 Docker 容器）上的绝对路径。")}
        </p>

        {error && <p className="mt-3 text-[11px] text-destructive">{error}</p>}

        <Button
          className="mt-4 w-full"
          disabled={busy !== null || (!desktop && !rootPath.trim())}
          onClick={() => void run("create")}
        >
          {busy === "create" ? (
            <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />
          ) : (
            <FolderPlus className="mr-1.5 size-3.5" aria-hidden />
          )}
          {desktop && !rootPath.trim()
            ? translate("选择目录并创建")
            : translate("创建资源库")}
        </Button>

        <div className="my-4 h-px bg-border" aria-hidden />

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[12px] font-medium text-foreground">{translate("已经有一个资源库目录？")}</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              {" "}{translate("直接选它即可：会读回原本的库名与内容，不会覆盖。这里不用填名称。")}{" "}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={busy !== null || (!desktop && !rootPath.trim())}
            onClick={() => void run("import")}
          >
            {busy === "import" ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />
            ) : (
              <FolderInput className="mr-1.5 size-3.5" aria-hidden />
            )}
            {" "}{translate("导入")}{" "}</Button>
        </div>
      </div>
    </Shell>
  );
}

/**
 * 全屏外壳：无边框窗口的拖拽条 + 窗口按钮。
 *
 * 拖拽条压在最上层但只有 44px 高，按钮用 `z-10` 盖在它上面才点得到
 * （`WindowControls` 自己也带着「不能放在拖拽区上」的注释）。
 */
function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex h-full min-h-screen flex-col bg-background text-foreground">
      <div
        data-tauri-drag-region="deep"
        className="absolute inset-x-0 top-0 flex h-11 items-center gap-2 px-4 text-[11px] font-medium text-muted-foreground"
      >
        <BrandLogo className="size-[18px]" />
        <span>HDM Assets</span>
      </div>
      <WindowControls className="absolute right-0 top-0 z-10" />

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-16">
        {children}
      </div>
    </div>
  );
}
