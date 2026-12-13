import { Navigate } from "react-router-dom";
import { LibrarySplash } from "@/components/LibrarySplash";
import { useLibraries } from "@/api/useCurrentLibrary";
import { useLibraryStore } from "@/store/libraryStore";

/**
 * `/library` —— 落到哪个库（迭代 43 / D-094）。
 *
 * 优先级：上次打开的库（localStorage）→ 默认采集库（`app_settings`）→ 列表第一个。
 * 上一次打开的库可能被删掉了，所以必须校验它还在列表里。
 */
export default function LibraryEntry() {
  const query = useLibraries();
  const stored = useLibraryStore((state) => state.id);

  if (query.isPending) {
    return <LibrarySplash />;
  }

  const libraries = query.data?.libraries ?? [];
  const target =
    libraries.find((item) => item.id === stored) ??
    libraries.find((item) => item.current) ??
    libraries[0];

  // 一个库都没有：交给首次引导页 `/init`（建库 / 导入两个入口）。
  // 不能在这里给一句「去素材页的库切换器新建」——素材页要库 id 才进得去，
  // 那句提示指向的是死路（`/library/:id` 校验失败又会跳回这里）。
  // 库列表请求失败时也走这条路：`/init` 自己会显示错误态与重试。
  if (!target) {
    return <Navigate to="/init" replace />;
  }

  return <Navigate to={`/library/${encodeURIComponent(target.id)}/assets`} replace />;
}
