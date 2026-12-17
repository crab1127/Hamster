import { translate } from "@/i18n";
import { Link } from "react-router-dom";
import { useVirtualFolderTree, useWatchRoots } from "./_/hooks";
import { flattenVirtualFolders } from "./_/virtualFolderTree";
import { folderDisplayName, useAssetsPaths } from "./_paths";

/** `/library/:id/assets/folders` —— 未选中具体文件夹时的引导页。 */
export default function AssetsFoldersPage() {
  const paths = useAssetsPaths();
  const rootsQuery = useWatchRoots();
  const virtualQuery = useVirtualFolderTree();
  const roots = rootsQuery.data ?? [];
  const virtuals = flattenVirtualFolders(virtualQuery.data?.tree ?? []);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold">{translate("文件夹")}</h1>
          <p className="text-[11px] text-muted-foreground">
            {" "}{translate("物理目录 = 监控根；虚拟夹只做归类映射，不改磁盘路径。")}{" "}</p>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {(rootsQuery.isLoading || virtualQuery.isLoading) && (
          <p className="text-xs text-muted-foreground">{translate("加载中…")}</p>
        )}
        {!rootsQuery.isLoading &&
          !virtualQuery.isLoading &&
          roots.length === 0 &&
          virtuals.length === 0 && (
            <div className="mx-auto max-w-sm text-center">
              <p className="text-sm text-muted-foreground">{translate("还没有文件夹。")}</p>
              <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                {" "}{translate("在左侧点 + 添加监控目录，或点文件夹图标新建虚拟夹。")}{" "}</p>
            </div>
          )}
        {roots.length > 0 && (
          <section className="mx-auto mb-8 max-w-md space-y-2">
            <h2 className="text-[11px] font-medium text-muted-foreground">{translate("物理（监控）")}</h2>
            <ul className="space-y-2">
              {roots.map((root) => (
                <li key={root.id}>
                  <Link
                    to={paths.folder(root.id)}
                    className="flex items-center justify-between border border-border px-3 py-2 text-xs hover:bg-muted/40"
                  >
                    <span className="truncate font-medium">{folderDisplayName(root.path)}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground" title={root.path}>
                      {" "}{translate("打开")}{" "}</span>
                  </Link>
                  <p className="truncate px-3 pt-0.5 text-[11px] text-muted-foreground">{root.path}</p>
                </li>
              ))}
            </ul>
          </section>
        )}
        {virtuals.length > 0 && (
          <section className="mx-auto max-w-md space-y-2">
            <h2 className="text-[11px] font-medium text-muted-foreground">{translate("虚拟")}</h2>
            <ul className="space-y-2">
              {virtuals.map((folder) => (
                <li key={folder.id}>
                  <Link
                    to={paths.virtualFolder(folder.id)}
                    className="flex items-center justify-between border border-border px-3 py-2 text-xs hover:bg-muted/40"
                    style={{ paddingLeft: 12 + folder.depth * 12 }}
                  >
                    <span className="truncate font-medium">{folder.name}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {folder.asset_count}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
