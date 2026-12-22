import { translate } from "@/i18n";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Archive,
  Database,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Pencil,
  Star,
  Trash2,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@hdm/ui/components/alert-dialog";
import { Button } from "@hdm/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { toast } from "@hdm/ui/components/toast";
import { librariesApi } from "@/api/assets";
import { useLibraries } from "@/api/useCurrentLibrary";
import type { LibraryDTO, LibraryMetadata } from "@/api/types";
import { describeError } from "@/lib/errors";
import { formatBytes } from "@/lib/format";
import { isDesktop, pickAssets, revealPath } from "@/lib/desktop";
import { createLibrary, folderName, resolveLibraryRoot } from "@/lib/librarySetup";
import { rootQueryClient } from "@/lib/queryClient";
import { useLibraryStore } from "@/store/libraryStore";

type DialogKind = "create" | "import" | "rename" | "remove" | "backup" | null;

const refreshLibraries = () =>
  rootQueryClient.invalidateQueries({ queryKey: ["libraries"] });

/**
 * 设置页「资源库」：库的集中管理入口。
 *
 * 与顶栏库切换器共用同一套底层链路（`librarySetup` + `librariesApi`），
 * 但这里不依赖 `ScanProvider`（设置页不在库路由下），把"切库/扫描"留给顶栏，
 * 只做纯粹的库登记管理：新建、导入、改名、默认库、移除、打开目录、备份。
 *
 * 「默认库」同时决定裸 `/api/...`（扩展截图 / 剪藏）与采集的落点——
 * 服务端写的是同一个 `collect.default_library_id`，所以不另设"采集库"开关。
 */
export function LibrariesSettings() {
  const navigate = useNavigate();
  const desktop = isDesktop();
  const query = useLibraries();
  const libraries = query.data?.libraries ?? [];
  const storedId = useLibraryStore((state) => state.id);

  const [dialog, setDialog] = useState<DialogKind>(null);
  const [target, setTarget] = useState<LibraryDTO | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 备份对话框状态：先取元数据摘要，再选目录写出。
  const [summary, setSummary] = useState<LibraryMetadata | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [includeFiles, setIncludeFiles] = useState(true);

  const open = (kind: Exclude<DialogKind, null>, library: LibraryDTO | null = null) => {
    setError(null);
    setTarget(library);
    setNameInput(kind === "rename" ? (library?.name ?? "") : "");
    setRootPath("");
    setDialog(kind);
    if (kind === "backup") {
      setSummary(null);
      setIncludeFiles(true);
      setSummaryLoading(true);
      void librariesApi
        .metadata(library!.id)
        .then(setSummary)
        .catch((cause) => setError(describeError(cause)))
        .finally(() => setSummaryLoading(false));
    }
  };

  const close = () => {
    setDialog(null);
    setTarget(null);
    setError(null);
  };

  /** 新建与导入走同一个建库接口，区别只在库名来源。 */
  const submitCreate = async (mode: "create" | "import") => {
    const root = await resolveLibraryRoot(rootPath);
    if (!root) {
      setError(
        desktop
          ? translate("请选择或填写库目录")
          : translate("请填写服务端本机上的库目录绝对路径"),
      );
      return;
    }
    const name = mode === "import" ? folderName(root) : nameInput.trim() || folderName(root);
    setBusy(true);
    setError(null);
    try {
      const created = await createLibrary(root, name);
      close();
      toast.add({ title: translate("资源库已就绪"), description: created.name, type: "success" });
      // 设置页停留原地；想进库从侧栏或顶栏切换即可。
      await refreshLibraries();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitRename = async () => {
    if (!target) {
      return;
    }
    const name = nameInput.trim();
    if (!name) {
      setError(translate("库名不能为空"));
      return;
    }
    if (name === target.name) {
      close();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await librariesApi.update(target.id, { name });
      await refreshLibraries();
      close();
      toast.add({ title: translate("已保存库名"), type: "success" });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const markDefault = async (library: LibraryDTO) => {
    setBusy(true);
    try {
      await librariesApi.setDefault(library.id);
      await refreshLibraries();
      toast.add({
        title: translate("「{{p0}}」已设为默认库", { p0: library.name }),
        description: translate("扩展截图、网页剪藏与采集缺省都会落到这个库"),
        type: "success",
      });
    } catch (cause) {
      toast.add({ title: translate("设置默认库失败"), description: describeError(cause), type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const submitRemove = async () => {
    if (!target) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const removedId = target.id;
      await librariesApi.remove(removedId);
      if (storedId === removedId) {
        useLibraryStore.getState().setLibrary(null);
      }
      await refreshLibraries();
      close();
      toast.add({ title: translate("已移除资源库登记"), type: "success" });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitBackup = async () => {
    if (!target) {
      return;
    }
    const picked = await pickAssets("folders");
    const targetDir = picked[0];
    if (!targetDir) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await librariesApi.exportLibrary(target.id, {
        target_dir: targetDir,
        kind: includeFiles ? "all" : "database",
      });
      close();
      toast.add({
        title: translate("备份完成"),
        description: translate("{{p0}} 个文件 · {{p1}}", { p0: result.files_written, p1: formatBytes(result.bytes_written) }),
        type: "success",
      });
      void revealPath(result.path);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-medium text-foreground">{translate("已登记的资源库")}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {" "}{translate("每个库是独立目录，可整体搬走；移除登记不会删除磁盘文件。")}{" "}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => open("import")}>
              <FolderInput className="size-3.5" aria-hidden />
              {" "}{translate("导入已有库")}{" "}</Button>
            <Button size="sm" onClick={() => open("create")}>
              <FolderPlus className="size-3.5" aria-hidden />
              {" "}{translate("新建资源库")}{" "}</Button>
          </div>
        </div>

        {query.isError && (
          <p className="text-[11px] text-destructive">{translate("读取资源库失败：")}{describeError(query.error)}</p>
        )}
        {query.isPending && <p className="text-[11px] text-muted-foreground">{translate("正在读取资源库…")}</p>}

        {libraries.length > 0 && (
          <ul className="space-y-2">
            {libraries.map((library) => (
              <li
                key={library.id}
                className="rounded-xl border border-border/70 bg-card px-3.5 py-3 shadow-sm"
              >
                <div className="flex flex-wrap items-start gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Database className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-foreground">{library.name}</span>
                      {library.current && (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] leading-4 text-primary">
                          {" "}{translate("默认库")}{" "}</span>
                      )}
                      {storedId === library.id && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] leading-4 text-muted-foreground">
                          {" "}{translate("上次打开")}{" "}</span>
                      )}
                    </div>
                    <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={library.root}>
                      {library.root}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      title={translate("改名")}
                      onClick={() => open("rename", library)}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      title={translate("备份（桌面端）")}
                      disabled={!desktop}
                      onClick={() => open("backup", library)}
                    >
                      <Archive className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      title={translate("打开所在目录")}
                      disabled={!desktop}
                      onClick={() => void revealPath(library.root)}
                    >
                      <FolderOpen className="size-3.5" aria-hidden />
                    </Button>
                    {!library.current && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title={translate("设为默认库（同时作为扩展截图与采集落点）")}
                        disabled={busy}
                        onClick={() => void markDefault(library)}
                      >
                        <Star className="size-3.5" aria-hidden />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      title={library.current ? translate("默认库不能移除，请先设另一个库为默认") : translate("移除登记（不删磁盘文件）")}
                      disabled={library.current}
                      onClick={() => open("remove", library)}
                    >
                      <Trash2 className="size-3.5 text-destructive" aria-hidden />
                    </Button>
                  </div>
                </div>
                <button
                  type="button"
                  className="mt-2 text-[11px] text-primary hover:underline"
                  onClick={() => navigate(`/library/${encodeURIComponent(library.id)}/assets`)}
                >
                  {" "}{translate("打开这个库 →")}{" "}</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-xl border border-border/70 bg-muted/30 px-4 py-3.5">
        <div className="flex items-center gap-2">
          <HardDrive className="size-4 text-muted-foreground" aria-hidden />
          <p className="text-xs font-medium text-foreground">{translate("默认库的作用")}</p>
        </div>
        <p className="text-[11px] leading-5 text-muted-foreground">
          {" "}{translate("裸")}{" "}<code className="font-mono">/api/...</code> {" "}{translate("请求（浏览器扩展截图、网页剪藏、链接入库） 和采集没有指定库时的下载，都落到默认库。用顶栏库切换器进入某个库只影响当前界面， 不会改变默认库。")}{" "}</p>
      </section>

      {/* 新建 / 导入：名称 + 目录两步，和引导页共用同一条建库链路 */}
      <Dialog open={dialog === "create" || dialog === "import"} onOpenChange={(v) => !v && close()}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{dialog === "import" ? translate("导入已有资源库") : translate("新建资源库")}</DialogTitle>
            <DialogDescription>
              {dialog === "import"
                ? translate("选择已有库目录：会读回原本的库名与内容，不会覆盖。")
                : translate("每个库是一个独立目录，数据库、缩略图与托管素材都在里面。")}
            </DialogDescription>
          </DialogHeader>
          {dialog === "create" && (
            <input
              autoFocus
              value={nameInput}
              placeholder={translate("库名称（留空用目录名）")}
              aria-label={translate("库名称")}
              onChange={(event) => setNameInput(event.target.value)}
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
            />
          )}
          <input
            value={rootPath}
            placeholder={
              desktop
                ? translate("库目录（可留空后用对话框选择）")
                : translate("库目录绝对路径（服务端本机）")
            }
            aria-label={translate("库目录路径")}
            onChange={(event) => setRootPath(event.target.value)}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 font-mono text-[11px] outline-none focus-visible:border-ring"
          />
          {!desktop && (
            <p className="text-[11px] text-muted-foreground">
              {translate("填写运行 server 的机器（或 Docker 容器）上的绝对路径。")}
            </p>
          )}
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={close}>
              {" "}{translate("取消")}{" "}</Button>
            <Button
              size="sm"
              disabled={busy || (!desktop && !rootPath.trim())}
              onClick={() => void submitCreate(dialog === "import" ? "import" : "create")}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {desktop && !rootPath.trim()
                ? `${translate("选择目录并")}${dialog === "import" ? translate("导入") : translate("创建")}`
                : dialog === "import"
                  ? translate("导入")
                  : translate("创建资源库")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 改名 */}
      <Dialog open={dialog === "rename"} onOpenChange={(v) => !v && close()}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("修改库名")}</DialogTitle>
            <DialogDescription>{translate("只改显示名称；库目录与数据都不动。")}</DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            value={nameInput}
            aria-label={translate("库名称")}
            onChange={(event) => setNameInput(event.target.value)}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={close}>
              {" "}{translate("取消")}{" "}</Button>
            <Button size="sm" disabled={busy || !nameInput.trim()} onClick={() => void submitRename()}>
              {busy ? translate("保存中…") : translate("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 备份：元数据摘要 + 可选连库内文件 */}
      <Dialog open={dialog === "backup"} onOpenChange={(v) => !v && close()}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("备份「{{p0}}」", { p0: target?.name ?? "" })}</DialogTitle>
            <DialogDescription>
              {" "}{translate("写出数据库快照与元数据清单；备份目录自带 library.json，之后可导入成一份副本。")}{" "}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1 rounded-md bg-muted/50 px-2 py-1.5 text-[11px]">
            {summaryLoading ? (
              <p className="text-muted-foreground">{translate("正在统计…")}</p>
            ) : summary ? (
              <>
                <p>
                  {summary.counts.assets} {" "}{translate("个素材（托管")}{" "}{summary.counts.managed}）· {summary.counts.tags} {" "}{translate("个标签 ·")}{" "}
                  {summary.counts.folders} {" "}{translate("个文件夹 ·")}{" "}{summary.counts.boards} {" "}{translate("个画板")}{" "}</p>
                <p className="truncate text-muted-foreground" title={summary.root}>
                  {summary.root}
                </p>
              </>
            ) : (
              <p className="text-muted-foreground">{translate("未取到统计，仍可直接备份。")}</p>
            )}
          </div>
          <label className="flex items-center gap-2 py-1 text-xs">
            <input
              type="checkbox"
              checked={includeFiles}
              onChange={(event) => setIncludeFiles(event.target.checked)}
              className="size-3.5"
            />
            {" "}{translate("连同素材文件（托管素材、缩略图、字幕）")}{" "}</label>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={close}>
              {" "}{translate("取消")}{" "}</Button>
            <Button
              size="sm"
              disabled={!desktop || busy || summaryLoading}
              onClick={() => void submitBackup()}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {" "}{translate("选择目录并备份")}{" "}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 移除：只删登记，二次确认 */}
      <AlertDialog open={dialog === "remove"} onOpenChange={(v) => !v && close()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{translate("移除「")}{target?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("只从列表移除登记并关闭连接，库目录与素材文件都不删除。之后可用「导入已有库」选同一目录加回来。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void submitRemove();
              }}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : translate("移除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default LibrariesSettings;


