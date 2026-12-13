import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, Database, FolderPlus, Loader2, Star } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { Button } from "@hdm/ui/components/button";
import { librariesApi } from "@/api/assets";
import { useCurrentLibrary } from "@/api/useCurrentLibrary";
import type { LibraryDTO } from "@/api/types";
import { describeError } from "@/lib/errors";
import { isDesktop } from "@/lib/desktop";
import { createLibrary, pickLibraryRoot } from "@/lib/librarySetup";
import { rootQueryClient } from "@/lib/queryClient";

/**
 * 顶部库切换器。
 *
 * 迭代 43 起**切库 = 换地址**：`/library/:libraryId/assets`（D-094）。
 * 不重启服务、不清缓存（每个库有自己的 QueryClient），也不用 reload——
 * 路由变化本身就是「换一个库看」。
 *
 * 「默认库」是另一件事：裸 `/api/...`（浏览器扩展截图 / 剪藏）落到它，
 * 一般设成个人库，而不是你刚点开的那个共享库。
 */
export function LibrarySwitcher() {
  const navigate = useNavigate();
  const desktop = isDesktop();
  const { library: current, libraries } = useCurrentLibrary();

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const switchTo = (library: LibraryDTO) => {
    setOpen(false);
    if (library.id === current?.id) {
      return;
    }
    navigate(`/library/${encodeURIComponent(library.id)}/assets`);
  };

  const markDefault = async (library: LibraryDTO) => {
    setBusy(`default-${library.id}`);
    setError(null);
    try {
      await librariesApi.setDefault(library.id);
      // 库列表是全局数据，落在 rootQueryClient 上。
      await rootQueryClient.invalidateQueries({ queryKey: ["libraries"] });
      setBusy(null);
    } catch (cause) {
      setError(describeError(cause));
      setBusy(null);
    }
  };

  const createAndSwitch = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("库名不能为空");
      return;
    }
    // 选目录与建库都走 `lib/librarySetup`，和首次引导页共用同一套「取消 / 落默认库」语义。
    const root = await pickLibraryRoot();
    if (!root) {
      return;
    }
    setBusy("create");
    setError(null);
    try {
      const created = await createLibrary(root, trimmed);
      setCreating(false);
      setName("");
      setBusy(null);
      switchTo(created);
    } catch (cause) {
      setError(describeError(cause));
      setBusy(null);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setCreating(false);
          setName("");
          setOpen(true);
        }}
        title={current ? `${current.name}\n${current.root}` : "当前库"}
        className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground"
      >
        <Database className="size-4 shrink-0 text-muted-foreground/80" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">
          {current?.name ?? "加载库…"}
        </span>
        <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>资源库</DialogTitle>
            <DialogDescription>
              每个库是一个独立目录，数据库、缩略图与托管素材都在里面，可以整体搬走或同步。
              切换只是换一个地址看，不会重启服务。
            </DialogDescription>
          </DialogHeader>

          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {libraries.length === 0 && (
              <p className="px-1 py-2 text-[11px] text-muted-foreground">加载中…</p>
            )}
            {libraries.map((library) => (
              <div
                key={library.id}
                className={
                  "flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors " +
                  (library.id === current?.id
                    ? "border-primary/40 bg-primary/5"
                    : "border-border hover:bg-accent/40")
                }
              >
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => switchTo(library)}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="flex items-center gap-1.5">
                    <Database className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {library.name}
                    </span>
                    {library.id === current?.id && (
                      <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                        当前
                      </span>
                    )}
                    {library.current && (
                      <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary/80">
                        默认
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                    {library.root}
                  </span>
                </button>
                {!library.current && busy !== `default-${library.id}` && (
                  <button
                    type="button"
                    title="设为默认库（扩展截图 / 剪藏落到它）"
                    aria-label={`把 ${library.name} 设为默认库`}
                    disabled={busy !== null}
                    onClick={() => void markDefault(library)}
                    className="shrink-0 rounded p-1 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <Star className="size-3.5" aria-hidden />
                  </button>
                )}
                {busy === `default-${library.id}` && (
                  <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                )}
              </div>
            ))}
          </div>

          {!desktop && (
            <p className="text-[11px] text-muted-foreground">
              浏览器模式可以切换 / 查看所有已登记的库；新建库需要桌面端的目录选择框。
            </p>
          )}

          {error && <p className="text-[11px] text-destructive">{error}</p>}

          {creating ? (
            <div className="flex flex-col gap-2 rounded-lg border p-2.5">
              <input
                autoFocus
                value={name}
                placeholder="新库名称"
                aria-label="新库名称"
                onChange={(event) => setName(event.target.value)}
                className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
              />
              <p className="text-[11px] text-muted-foreground">
                下一步选择库目录；已有内容的目录会被识别为该目录对应的库，不会覆盖。
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  disabled={!desktop || !name.trim() || busy !== null}
                  onClick={() => void createAndSwitch()}
                >
                  {busy === "create" ? "创建中…" : "选择目录并创建"}
                </Button>
              </div>
            </div>
          ) : (
            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                关闭
              </Button>
              <Button
                size="sm"
                disabled={!desktop}
                onClick={() => {
                  setCreating(true);
                  setError(null);
                }}
              >
                <FolderPlus className="mr-1 size-3.5" aria-hidden />
                新建库
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
