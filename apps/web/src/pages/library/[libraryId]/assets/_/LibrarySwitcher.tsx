import { translate } from "@/i18n";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ChevronDown,
  Copy,
  Database,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Info,
  Layers,
  Loader2,
  RefreshCw,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@hdm/ui/components/dropdown-menu";
import { toast } from "@hdm/ui/components/toast";
import { librariesApi, watchRootsApi } from "@/api/assets";
import { useCurrentLibrary } from "@/api/useCurrentLibrary";
import type { LibraryDTO, LibraryMetadata } from "@/api/types";
import { queryKeys } from "@assets/_/hooks";
import { describeError } from "@/lib/errors";
import { formatBytes } from "@/lib/format";
import { isDesktop, pickAssets, revealPath } from "@/lib/desktop";
import { createLibrary, resolveLibraryRoot } from "@/lib/librarySetup";
import { useScanContext } from "@assets/_/ScanProvider";
import { rootQueryClient } from "@/lib/queryClient";

/**
 * 顶栏库切换器（迭代 43 起**切库 = 换地址**：`/library/:libraryId/assets`）。
 *
 * 交互按文件管理器的「资源库」惯例：点库名出下拉菜单，切库、新建、导入文件夹、
 * 打开所在目录、重新加载、改库信息、设默认、移除登记都在这一处。
 *
 * 「默认库」是另一件事：裸 `/api/...`（浏览器扩展截图 / 剪藏）落到它，
 * 一般设成个人库，而不是你刚点开的那个共享库。
 */
export function LibrarySwitcher() {
  const navigate = useNavigate();
  // 顶栏在库作用域内：这里的 client 是当前库的那一份，刷新只影响本库视图。
  const queryClient = useQueryClient();
  const desktop = isDesktop();
  const { startScan } = useScanContext();
  const { library: current, libraries } = useCurrentLibrary();

  const [createOpen, setCreateOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupSummary, setBackupSummary] = useState<LibraryMetadata | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  /** 备份是否连同库内文件（托管素材 / 缩略图 / 字幕）一起复制。 */
  const [includeFiles, setIncludeFiles] = useState(true);
  const [nameInput, setNameInput] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const others = libraries.filter((item) => item.id !== current?.id);

  const refreshLibraries = () =>
    rootQueryClient.invalidateQueries({ queryKey: ["libraries"] });

  const switchTo = (library: LibraryDTO) => {
    if (library.id === current?.id) {
      return;
    }
    navigate(`/library/${encodeURIComponent(library.id)}/assets`);
  };

  /**
   * 导入文件夹，两种落库方式（迭代 51 拆开）：
   *
   * - `index`：原地索引，**登记监控根**——文件留在原处，源目录层级由 watch_root
   *   直接表达，后续变动也由 watcher 跟踪；
   * - `copy`：复制进库，**不登记监控根**——`file_path` 已经指向库内，登记源目录
   *   只会在左侧留一个永远空的节点（物理树按 `file_path LIKE root%` 聚合），
   *   而且 watcher 对目录内新增文件仍按 index 处理，语义会悄悄退化。
   *   层级改由服务端镜像成虚拟文件夹（`mirror_folders`）。
   */
  const importFolder = async (mode: "index" | "copy") => {
    const picked = await pickAssets("folders");
    if (picked.length === 0) {
      return;
    }

    if (mode === "index") {
      for (const path of picked) {
        try {
          const result = await watchRootsApi.create({ path, recursive: true });
          // 父目录自动吸收子根、子目录已被祖先覆盖都不是错误：不阻断后面的扫描。
          if (result.outcome === "replaced") {
            toast.add({
              title: translate("已自动升级为父目录"),
              description: translate("已自动替换 {{p0}} 个子目录：{{p1}}", {
                p0: result.replaced_roots.length,
                p1: result.root.path,
              }),
              type: "success",
            });
          } else if (result.outcome === "already_covered") {
            toast.add({
              title: translate("已在监控范围内"),
              description: translate("由「{{p0}}」覆盖，无需重复添加", {
                p0: result.root.path,
              }),
              type: "success",
            });
          }
        } catch (cause) {
          toast.add({
            title: translate("添加文件夹失败"),
            description: describeError(cause),
            type: "error",
          });
          return;
        }
      }
    }

    try {
      // 走布局层的扫描器而不是裸 `assetsApi.scan`：它带轮询，完成时会刷新
      // 素材列表、虚拟夹树和监控根，否则复制完的文件夹要等手动刷新才出现。
      const started = await startScan(picked, mode, { mirrorFolders: mode === "copy" });
      await queryClient.invalidateQueries({ queryKey: queryKeys.watchRoots() });
      if (!started) {
        return;
      }
      toast.add({
        title: mode === "copy" ? translate("已开始复制到资源库") : translate("已添加文件夹"),
        description:
          mode === "copy"
            ? translate("后台复制中，完成后按原目录层级建好文件夹")
            : translate("正在后台扫描入库"),
        type: "success",
      });
    } catch (cause) {
      toast.add({ title: translate("扫描失败"), description: describeError(cause), type: "error" });
    }
  };

  /** 重新加载：清掉本库的查询缓存重取（不需要重启服务）。 */
  const reloadLibrary = async () => {
    await queryClient.invalidateQueries();
    await refreshLibraries();
    toast.add({ title: translate("已重新加载资源库"), type: "success" });
  };

  const markDefault = async () => {
    if (!current) {
      return;
    }
    try {
      await librariesApi.setDefault(current.id);
      await refreshLibraries();
      toast.add({ title: translate("「{{p0}}」已设为默认库", { p0: current.name }), type: "success" });
    } catch (cause) {
      toast.add({ title: translate("设置默认库失败"), description: describeError(cause), type: "error" });
    }
  };

  const submitCreate = async () => {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setError(translate("库名不能为空"));
      return;
    }
    // 选目录与建库都走 `lib/librarySetup`，和首次引导页共用同一套「取消 / 落默认库」语义。
    const root = await resolveLibraryRoot(rootPath);
    if (!root) {
      setError(
        desktop
          ? translate("请选择或填写库目录")
          : translate("请填写服务端本机上的库目录绝对路径"),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createLibrary(root, trimmed);
      setCreateOpen(false);
      setNameInput("");
      setRootPath("");
      navigate(`/library/${encodeURIComponent(created.id)}/assets`);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitInfo = async () => {
    if (!current) {
      return;
    }
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setError(translate("库名不能为空"));
      return;
    }
    if (trimmed === current.name) {
      setInfoOpen(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await librariesApi.update(current.id, { name: trimmed });
      await refreshLibraries();
      setInfoOpen(false);
      toast.add({ title: translate("已保存库信息"), type: "success" });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitRemove = async () => {
    if (!current) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const removedId = current.id;
      await librariesApi.remove(removedId);
      await refreshLibraries();
      setRemoveOpen(false);
      const next = libraries.find((item) => item.id !== removedId);
      navigate(next ? `/library/${encodeURIComponent(next.id)}/assets` : "/init", {
        replace: true,
      });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  /**
   * 打开备份对话框：先取元数据清单，让用户看到「将要备份什么」再动手。
   *
   * 清单只读、不落盘；真正写文件在 [`submitBackup`]，`target_dir` 来自原生目录框。
   */
  const openBackup = async () => {
    if (!current) {
      return;
    }
    setError(null);
    setBackupSummary(null);
    setIncludeFiles(true);
    setBackupBusy(false);
    setBackupOpen(true);
    setBackupLoading(true);
    try {
      setBackupSummary(await librariesApi.metadata(current.id));
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBackupLoading(false);
    }
  };

  const submitBackup = async () => {
    if (!current) {
      return;
    }
    const picked = await pickAssets("folders");
    const targetDir = picked[0];
    if (!targetDir) {
      return;
    }
    setBackupBusy(true);
    setError(null);
    try {
      const result = await librariesApi.exportLibrary(current.id, {
        target_dir: targetDir,
        kind: includeFiles ? "all" : "database",
      });
      setBackupOpen(false);
      toast.add({
        title: translate("备份完成"),
        description: translate("{{p0}} 个文件 · {{p1}}", { p0: result.files_written, p1: formatBytes(result.bytes_written) }),
        type: "success",
      });
      void revealPath(result.path);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={(triggerProps) => (
            <button
              {...triggerProps}
              type="button"
              aria-label={translate("资源库菜单")}
              title={current ? `${current.name}\n${current.root}` : translate("当前资源库")}
              className="flex h-7 max-w-[240px] min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] font-semibold tracking-tight transition-colors hover:bg-accent/60"
            >
              <span className="flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-primary/10 text-primary">
                <Database className="size-3.5" aria-hidden />
              </span>
              <span className="truncate">{current?.name ?? translate("加载资源库…")}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          )}
        />

        <DropdownMenuContent align="start" style={{ width: 236, minWidth: 236 }}>
          <div className="px-2 py-1.5">
            <p className="truncate text-[12px] font-medium text-foreground">
              {current?.name ?? translate("加载资源库…")}
            </p>
            <p
              className="mt-0.5 truncate text-[10px] text-muted-foreground"
              title={current?.root}
            >
              {current?.root ?? ""}
            </p>
          </div>
          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={() => {
              setNameInput("");
              setError(null);
              setCreateOpen(true);
            }}
          >
            <FolderPlus className="size-3.5" aria-hidden />
            {" "}{translate("新建资源库…")}{" "}</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={others.length === 0}>
              <Layers className="size-3.5" aria-hidden />
              {" "}{translate("打开其他资源库")}{" "}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent style={{ width: 240, minWidth: 240 }}>
              {others.length === 0 ? (
                <p className="px-2 py-1.5 text-[11px] text-muted-foreground">{translate("没有其他资源库")}</p>
              ) : (
                others.map((item) => (
                  <DropdownMenuItem key={item.id} onClick={() => switchTo(item)}>
                    <Database className="size-3.5" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.name}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">
                        {item.root}
                      </span>
                    </span>
                    {item.current && (
                      <span className="shrink-0 rounded bg-primary/10 px-1 text-[9px] leading-4 text-primary">
                        {" "}{translate("默认")}{" "}</span>
                    )}
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            disabled={!desktop}
            title={desktop ? translate("不搬动文件：登记为监控目录并扫描，后续变动持续跟踪") : translate("浏览器模式没有原生目录选择框")}
            onClick={() => void importFolder("index")}
          >
            <FolderInput className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block">{translate("添加文件夹索引")}</span>
              <span className="block text-[10px] text-muted-foreground">
                {" "}{translate("文件留在原处，持续跟踪变动")}{" "}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!desktop}
            title={desktop ? translate("复制进资源库目录，源文件保留，按原目录层级建同名文件夹") : translate("浏览器模式没有原生目录选择框")}
            onClick={() => void importFolder("copy")}
          >
            <Copy className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block">{translate("复制文件夹到资源库")}</span>
              <span className="block text-[10px] text-muted-foreground">
                {" "}{translate("副本入库，按原层级建文件夹")}{" "}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!desktop || !current}
            title={desktop ? current?.root : translate("浏览器模式无法定位本地目录")}
            onClick={() => {
              if (current) {
                void revealPath(current.root);
              }
            }}
          >
            <FolderOpen className="size-3.5" aria-hidden />
            {" "}{translate("打开所在目录")}{" "}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void reloadLibrary()}>
            <RefreshCw className="size-3.5" aria-hidden />
            {" "}{translate("重新加载资源库")}{" "}</DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            disabled={!current}
            onClick={() => {
              setNameInput(current?.name ?? "");
              setError(null);
              setInfoOpen(true);
            }}
          >
            <Info className="size-3.5" aria-hidden />
            {" "}{translate("库信息…")}{" "}</DropdownMenuItem>
          <DropdownMenuItem
            disabled={!desktop || !current}
            title={
              desktop
                ? translate("数据库快照 + 元数据清单，可选是否连素材文件")
                : translate("浏览器模式没有原生目录选择框")
            }
            onClick={() => void openBackup()}
          >
            <Archive className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block">{translate("备份资源库…")}</span>
              <span className="block text-[10px] text-muted-foreground">
                {" "}{translate("数据库快照 + 标签/文件夹/画板")}{" "}</span>
            </span>
          </DropdownMenuItem>
          {current && !current.current && (
            <DropdownMenuItem onClick={() => void markDefault()}>
              <Star className="size-3.5" aria-hidden />
              {" "}{translate("设为默认库")}{" "}</DropdownMenuItem>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuItem
            variant="destructive"
            disabled={!current || current.current}
            title={current?.current ? translate("默认库不能移除，请先把另一个库设为默认") : translate("只移除登记，不删除磁盘文件")}
            onClick={() => {
              setError(null);
              setRemoveOpen(true);
            }}
          >
            <Trash2 className="size-3.5" aria-hidden />
            {" "}{translate("移除资源库…")}{" "}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* 新建：名称 + 目录两步，和引导页同一套建库链路 */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            setRootPath("");
            setError(null);
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("新建资源库")}</DialogTitle>
            <DialogDescription>
              {" "}{translate("每个库是一个独立目录，数据库、缩略图与托管素材都在里面，可以整体搬走或同步。")}{" "}</DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            value={nameInput}
            placeholder={translate("库名称")}
            aria-label={translate("库名称")}
            onChange={(event) => setNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void submitCreate();
              }
            }}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          <input
            value={rootPath}
            placeholder={
              desktop
                ? translate("库目录（可留空后用对话框选择）")
                : translate("库目录绝对路径（服务端本机）")
            }
            aria-label={translate("库目录路径")}
            onChange={(event) => setRootPath(event.target.value)}
            className="mt-2 h-8 w-full rounded-md border border-input bg-transparent px-2 font-mono text-[11px] outline-none focus-visible:border-ring"
          />
          <p className="text-[11px] text-muted-foreground">
            {desktop
              ? translate("下一步选择库目录；已有内容的目录会被识别为该目录对应的库，不会覆盖。")
              : translate("填写运行 server 的机器（或 Docker 容器）上的绝对路径。")}
          </p>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              {" "}{translate("取消")}{" "}</Button>
            <Button
              size="sm"
              disabled={!nameInput.trim() || busy || (!desktop && !rootPath.trim())}
              onClick={() => void submitCreate()}
            >
              {busy
                ? translate("创建中…")
                : desktop && !rootPath.trim()
                  ? translate("选择目录并创建")
                  : translate("创建资源库")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 库信息：名称可改（PATCH），地址只读——它决定这个库在哪，改它等于搬库 */}
      <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("库信息")}</DialogTitle>
            <DialogDescription>
              {" "}{translate("名称只用于显示；库目录决定数据在哪，改名称不会移动任何文件。")}{" "}</DialogDescription>
          </DialogHeader>
          <label className="text-[11px] text-muted-foreground" htmlFor="library-name">
            {" "}{translate("名称")}{" "}</label>
          <input
            id="library-name"
            autoFocus
            value={nameInput}
            aria-label={translate("库名称")}
            onChange={(event) => setNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void submitInfo();
              }
            }}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          <div className="space-y-1">
            <p className="text-[11px] text-muted-foreground">{translate("库目录")}</p>
            <p className="truncate rounded-md bg-muted/50 px-2 py-1.5 text-[11px]" title={current?.root}>
              {current?.root ?? ""}
            </p>
          </div>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setInfoOpen(false)}>
              {" "}{translate("取消")}{" "}</Button>
            <Button size="sm" disabled={busy || !nameInput.trim()} onClick={() => void submitInfo()}>
              {busy ? translate("保存中…") : translate("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 备份：db 快照 + 元数据清单，可选连库内文件；产物可直接当新库导入 */}
      <Dialog open={backupOpen} onOpenChange={setBackupOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("备份资源库「{{p0}}」", { p0: current?.name ?? "" })}</DialogTitle>
            <DialogDescription>
              {" "}{translate("写出数据库快照与元数据清单（标签、虚拟夹、画板、监控目录）。备份目录自带 library.json，之后在「新建资源库」里选它就能恢复成一份副本。")}{" "}</DialogDescription>
          </DialogHeader>

          <div className="space-y-1 rounded-md bg-muted/50 px-2 py-1.5 text-[11px]">
            {backupLoading ? (
              <p className="text-muted-foreground">{translate("正在统计…")}</p>
            ) : backupSummary ? (
              <>
                <p>
                  {backupSummary.counts.assets} {" "}{translate("个素材（托管")}{" "}{backupSummary.counts.managed}）·{" "}
                  {backupSummary.counts.tags} {" "}{translate("个标签 ·")}{" "}{backupSummary.counts.folders} {" "}{translate("个文件夹 ·")}{" "}
                  {backupSummary.counts.boards} {" "}{translate("个画板")}{" "}</p>
                <p className="truncate text-muted-foreground" title={backupSummary.root}>
                  {backupSummary.root}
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
            {" "}{translate("连同素材文件一起备份（托管素材、缩略图、字幕）")}{" "}</label>
          <p className="text-[11px] text-muted-foreground">
            {" "}{translate("不勾选只备份数据库与元数据，体积最小；原地索引的素材本来就在库外，不随库复制。")}{" "}</p>
          {!desktop && (
            <p className="text-[11px] text-muted-foreground">
              {" "}{translate("浏览器版没有目录选择框，备份请在桌面端操作。")}{" "}</p>
          )}

          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setBackupOpen(false)}>
              {" "}{translate("取消")}{" "}</Button>
            <Button
              size="sm"
              disabled={!desktop || !current || backupBusy || backupLoading}
              onClick={() => void submitBackup()}
            >
              {backupBusy ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  {" "}{translate("备份中…")}{" "}</>
              ) : (
                translate("选择目录并备份")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{translate("移除资源库「")}{current?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("只从列表里移除登记并关闭连接，库目录与里面的素材文件都不会被删除。 之后可以通过「新建资源库」选同一目录把它加回来。")}{" "}</AlertDialogDescription>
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
              {busy ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                translate("移除")
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
