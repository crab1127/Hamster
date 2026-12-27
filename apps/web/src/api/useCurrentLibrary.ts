import { useQuery } from "@tanstack/react-query";
import { useLocation, useParams } from "react-router-dom";
import { librariesApi } from "@/api/assets";
import type { LibraryDTO } from "@/api/types";
import { rootQueryClient } from "@/lib/queryClient";
import { libraryIdFromLocation, useLibraryStore } from "@/store/libraryStore";

/**
 * 库列表与「当前库」（迭代 43 / D-094）。
 *
 * 库列表是**全局**数据：它必须落在 `rootQueryClient` 里，而不是当前库的
 * 作用域缓存——否则每个库各存一份，切库后看到的是过期列表。
 */
export function useLibraries() {
  return useQuery(
    {
      queryKey: ["libraries"],
      queryFn: librariesApi.list,
      staleTime: 10_000,
      retry: 1,
    },
    // 显式指定 client：库作用域下的组件（如库切换器）也必须读同一份库列表，
    // 否则每个库各存一份，切库后看到的是过期数据。
    rootQueryClient,
  );
}

/**
 * 「当前库 id」的订阅入口，与请求前缀 `libraryPrefix()` 取同一个地址栏值。
 *
 * 事件订阅等跨页面 hook 用它过滤全局推送：它随路由变化重渲染，
 * 不读 `libraryStore.id`（那是「上次打开的库」，只在 `/library` 兜底时有用）。
 */
export function useCurrentLibraryId(): string | null {
  useLocation();
  return libraryIdFromLocation();
}

/**
 * 当前库 = 地址栏里的 `:libraryId`。
 *
 * 迭代 43 起 URL 是唯一事实源：直接改地址、浏览器后退、分享链接都能正确落库，
 * 不再依赖 localStorage 与界面的隐式同步。
 */
export function useCurrentLibrary(): {
  /** 地址里的库；不在列表里（还没加载 / 已删除）时为 null。 */
  library: LibraryDTO | null;
  libraries: LibraryDTO[];
  /** 列表加载完成（或失败）——失败也放行，让页面自己显示错误态。 */
  ready: boolean;
} {
  const params = useParams<{ libraryId?: string }>();
  const stored = useLibraryStore((state) => state.id);
  const query = useLibraries();

  const libraries = query.data?.libraries ?? [];
  const id = params.libraryId ?? stored ?? null;
  const library = libraries.find((item) => item.id === id) ?? null;

  return { library, libraries, ready: query.isSuccess || query.isError };
}

/**
 * 采集落点库：地址里的库 → 上次打开的库 → 默认库 → 列表第一个。
 */
export function useResolvedLibraryId(): string | null {
  const params = useParams<{ libraryId?: string }>();
  const stored = useLibraryStore((state) => state.id);
  const { libraries } = useCurrentLibrary();
  if (params.libraryId) {
    return params.libraryId;
  }
  if (stored && libraries.some((item) => item.id === stored)) {
    return stored;
  }
  const fallback = libraries.find((item) => item.current) ?? libraries[0];
  return fallback?.id ?? null;
}
