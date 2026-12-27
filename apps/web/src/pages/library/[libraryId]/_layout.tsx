import { useLayoutEffect } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { LibrarySplash } from "@/components/LibrarySplash";
import { useLibraries } from "@/api/useCurrentLibrary";
import { KeepAliveOutlet } from "@/router/keepAlive";
import { libraryQueryClient } from "@/lib/queryClient";
import { useLibraryStore } from "@/store/libraryStore";
import { useAssetsUiStore } from "@assets/_/selectionStore";
import { useAssetsSearchStore } from "@assets/_/search/assetsSearchStore";

/**
 * 库作用域布局（迭代 43 / D-094）：`/library/:libraryId/*`。
 *
 * 三件事：
 * 1. **校验库存在** —— 地址里的库被删了 / 手抖写错，回 `/library` 重新挑，而不是
 *    让每个子页面各自吃一个 404。
 * 2. **隔离查询缓存** —— 每个库一个 `QueryClient`，素材/标签的 queryKey 不用带库 id。
 * 3. **模块级 keepAlive** —— 根 Outlet 只按库切分支（切库即重建），库内模块的
 *    滚动位置与扫描态由这里的 `KeepAliveOutlet` 保留。
 */
export default function LibraryLayout() {
  const { libraryId = "" } = useParams<{ libraryId: string }>();
  const { pathname } = useLocation();
  const query = useLibraries();
  const stored = useLibraryStore((state) => state.id);
  const setLibrary = useLibraryStore((state) => state.setLibrary);
  const resetSelection = useAssetsUiStore((state) => state.resetForLibrary);
  const resetSearch = useAssetsSearchStore((state) => state.resetForLibrary);

  // 记住最后打开的库：只影响 `/library` 的落点，不参与请求前缀（前缀看地址）。
  useLayoutEffect(() => {
    if (libraryId && stored !== libraryId) {
      setLibrary(libraryId);
    }
  }, [libraryId, stored, setLibrary]);

  // 单例 UI store 按库重置：选中态、筛选、排序、视图不跨库携带。
  // 子页的深链回填在 passive effect 中运行，晚于这里的 layout effect。
  useLayoutEffect(() => {
    resetSelection();
    resetSearch();
  }, [libraryId, resetSelection, resetSearch]);

  if (query.isPending) {
    return <LibrarySplash />;
  }

  const libraries = query.data?.libraries ?? [];
  if (!libraries.some((item) => item.id === libraryId)) {
    return <Navigate to="/library" replace />;
  }

  // `/library/abc` 本身没有页面，进库默认落到素材页。
  if (pathname.replace(/\/+$/, "") === `/library/${libraryId}`) {
    return <Navigate to={`/library/${encodeURIComponent(libraryId)}/assets`} replace />;
  }

  return (
    <QueryClientProvider client={libraryQueryClient(libraryId)}>
      <KeepAliveOutlet />
    </QueryClientProvider>
  );
}
