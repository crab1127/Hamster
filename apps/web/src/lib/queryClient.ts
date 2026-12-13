import { QueryClient } from "@tanstack/react-query";

/**
 * 两级查询缓存（迭代 43 / D-094）。
 *
 * 库内数据（素材、标签、虚拟文件夹、画布…）的 queryKey 里没有库 id，
 * 因为改造 69 处 key 既容易漏又难以后检索。改成**每个库一个 QueryClient**：
 * 缓存天然按库隔离，切库不会把上一个库的列表当成这个库的渲染出来，
 * 切回旧库还能直接命中缓存。
 *
 * 全局数据（库列表、健康检查、模型 / 工具）走 `rootQueryClient`——
 * 库内组件要读它们时必须显式传 `queryClient: rootQueryClient`，
 * 否则会落到库作用域里，出现「每个库各有一份库列表」的怪状。
 */
export const rootQueryClient = new QueryClient();

/** 库作用域的 client；最多保留 8 个库的缓存，超出按最久未用淘汰。 */
const MAX_SCOPES = 8;
const scopes = new Map<string, QueryClient>();

export function libraryQueryClient(libraryId: string): QueryClient {
  const existing = scopes.get(libraryId);
  if (existing) {
    // 刷新 LRU 顺序：Map 保序，重新插入即移到末尾。
    scopes.delete(libraryId);
    scopes.set(libraryId, existing);
    return existing;
  }
  const client = new QueryClient();
  scopes.set(libraryId, client);
  while (scopes.size > MAX_SCOPES) {
    const oldest = scopes.keys().next().value;
    if (!oldest) break;
    scopes.delete(oldest);
  }
  return client;
}
