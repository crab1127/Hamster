import { translate } from "@/i18n";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FolderPlus, FolderTree, Loader2, Trash2 } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { watchRootsApi } from "@/api/assets";
import { useLibraries } from "@/api/useCurrentLibrary";
import type { LibraryDTO, WatchRootDTO } from "@/api/types";
import { describeError } from "@/lib/errors";
import { isDesktop, pickAssets } from "@/lib/desktop";
import { useLibraryStore } from "@/store/libraryStore";

/**
 * 设置页「监控目录」：跨库集中管理 watch roots。
 *
 * 监控根是**库级**数据，而设置页不在库路由下——这里用 `forLibrary(id)` 显式带上
 * 目标库 id，配合库选择器管理任意库，不受"上次打开的库"影响。queryKey 带库 id
 * 防止切库串缓存。
 *
 * 监控根只有增删（recursive 在添加时定），没有修改接口；登记后由 watcher 持续跟踪
 * 变动，存量文件的首次入库仍需到库内扫描一次（顶栏库菜单或过滤页的重新扫描）。
 */
export function WatchRootsSettings() {
  const desktop = isDesktop();
  const librariesQuery = useLibraries();
  const libraries = librariesQuery.data?.libraries ?? [];
  const storedId = useLibraryStore((state) => state.id);

  const [selectedId, setSelectedId] = useState<string>("");
  const [pathInput, setPathInput] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 库列表到手后选一个：优先上次打开的库，其次默认库，再退到第一个。
  useEffect(() => {
    if (selectedId || libraries.length === 0) {
      return;
    }
    const initial =
      libraries.find((item) => item.id === storedId) ??
      libraries.find((item) => item.current) ??
      libraries[0];
    if (initial) {
      setSelectedId(initial.id);
    }
  }, [libraries, storedId, selectedId]);

  const selected: LibraryDTO | undefined = libraries.find((item) => item.id === selectedId);

  const rootsQuery = useQuery<WatchRootDTO[]>({
    queryKey: ["settings-watch-roots", selectedId],
    queryFn: () => watchRootsApi.forLibrary(selectedId).list(),
    enabled: Boolean(selectedId),
    staleTime: 30_000,
  });
  const roots = rootsQuery.data ?? [];

  const refresh = () => rootsQuery.refetch();

  const addRoots = async (paths: string[]) => {
    if (!selectedId || paths.length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    const api = watchRootsApi.forLibrary(selectedId);
    try {
      let added = 0;
      let replacedCount = 0;
      for (const path of paths) {
        // 重复登记、已被祖先覆盖、父目录吸收子根都由服务端幂等处理，不再报错。
        const result = await api.create({ path, recursive });
        if (result.outcome === "added" || result.outcome === "replaced") {
          added += 1;
        }
        replacedCount += result.replaced_roots.length;
      }
      setPathInput("");
      await refresh();
      toast.add({
        title: added > 0 ? translate("已登记 {{p0}} 个监控目录", { p0: added }) : translate("这些目录已在监控中"),
        description:
          replacedCount > 0
            ? translate("已自动用父目录替换 {{p0}} 个子目录；watcher 会持续跟踪，存量文件请到库内扫描一次", {
                p0: replacedCount,
              })
            : added > 0
              ? translate("watcher 会持续跟踪；存量文件请到库内扫描一次")
              : undefined,
        type: "success",
      });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeRoot = async (root: WatchRootDTO) => {
    if (!selectedId) {
      return;
    }
    if (!window.confirm(translate("移除监控目录「{{p0}}」？\n只停止跟踪，不会删除已入库的素材或磁盘文件。", { p0: root.path }))) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await watchRootsApi.forLibrary(selectedId).remove(root.id);
      await refresh();
      toast.add({ title: translate("已移除监控目录"), type: "success" });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-3">
        <div>
          <p className="text-xs font-medium text-foreground">{translate("监控目录")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}{translate("登记后 watcher 会持续跟踪目录里的新增与改动并自动入库。不能监控库根目录本身； 存量文件的首次扫描仍需到库内触发一次。")}{" "}</p>
        </div>

        <label className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {" "}{translate("要管理的库")}{" "}<select
            value={selectedId}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setError(null);
            }}
            className="h-8 max-w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
          >
            {libraries.length === 0 && <option value="">{translate("暂无资源库")}</option>}
            {libraries.map((library) => (
              <option key={library.id} value={library.id}>
                {library.name}
                {library.current ? translate("（默认）") : ""}
              </option>
            ))}
          </select>
          {selected && (
            <span className="truncate font-mono text-[10px]" title={selected.root}>
              {selected.root}
            </span>
          )}
        </label>

        {librariesQuery.isError && (
          <p className="text-[11px] text-destructive">{translate("读取资源库失败：")}{describeError(librariesQuery.error)}</p>
        )}

        <div className="space-y-2 rounded-xl border border-border/70 bg-card px-3.5 py-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              placeholder={translate("目录绝对路径，或用右侧按钮选择")}
              spellCheck={false}
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 font-mono text-[11px] outline-none focus-visible:border-ring"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!desktop || busy}
              title={desktop ? translate("选择文件夹") : translate("浏览器模式没有目录选择框")}
              onClick={async () => {
                const picked = await pickAssets("folders");
                if (picked.length > 0) {
                  setPathInput(picked[0]!);
                }
              }}
            >
              <FolderPlus className="size-3.5" aria-hidden />
              {" "}{translate("选择")}{" "}</Button>
            <Button
              size="sm"
              disabled={!selectedId || busy || !pathInput.trim()}
              onClick={() => void addRoots([pathInput.trim()])}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {" "}{translate("添加")}{" "}</Button>
          </div>
          <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={recursive}
              onChange={(event) => setRecursive(event.target.checked)}
              className="size-3.5"
            />
            {" "}{translate("包含子目录（递归监控）")}{" "}</label>
        </div>

        {error && <p className="text-[11px] text-destructive">{error}</p>}

        {rootsQuery.isError && (
          <p className="text-[11px] text-destructive">{translate("读取监控目录失败：")}{describeError(rootsQuery.error)}</p>
        )}
        {rootsQuery.isPending && selectedId && (
          <p className="text-[11px] text-muted-foreground">{translate("正在读取监控目录…")}</p>
        )}

        {selectedId && roots.length > 0 && (
          <ul className="space-y-2">
            {roots.map((root) => (
              <li
                key={root.id}
                className="flex items-center gap-3 rounded-xl border border-border/70 bg-card px-3.5 py-2.5 shadow-sm"
              >
                <FolderTree className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-[11px]" title={root.path}>
                    {root.path}
                  </p>
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {root.recursive ? translate("含子目录") : translate("仅本层")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  title={translate("移除监控")}
                  disabled={busy}
                  onClick={() => void removeRoot(root)}
                >
                  <Trash2 className="size-3.5 text-destructive" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {selectedId && !rootsQuery.isPending && roots.length === 0 && !rootsQuery.isError && (
          <p className="text-[11px] text-muted-foreground">{translate("这个库还没有监控目录。")}</p>
        )}
      </section>

      {selected && (
        <Link
          to={`/library/${encodeURIComponent(selected.id)}/assets`}
          className="inline-block text-[11px] text-primary hover:underline"
        >
          {" "}{translate("打开「")}{selected.name}{translate("」触发首次扫描 →")}{" "}</Link>
      )}
    </div>
  );
}

export default WatchRootsSettings;
