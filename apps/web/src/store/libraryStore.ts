import { create } from "zustand";

/**
 * 「当前库」的唯一事实源（迭代 43 / D-094）。
 *
 * 迭代 42 之前，库 id 存在 localStorage，请求前缀读它；于是 URL 与数据可能脱节
 * （分享出去的链接、后退、直接改地址都会串库）。迭代 43 把库塞进路由
 * `/library/:libraryId/...` 后，**URL 才是事实源**，localStorage 只记「上次打开哪个库」，
 * 供 `/library` 兜底重定向与侧栏默认落点使用。
 */
const STORAGE_KEY = "hdm.currentLibraryId";

/** 从路径里取库 id：`/library/abc/assets` → `abc`。不是库路由时返回 null。 */
export function libraryIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/library\/([^/?#]+)/);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    // 非法百分号编码：当作没有库段，退回 store 里的库。
    return null;
  }
}

/**
 * 当前地址里的库 id。兼容 Tauri 的 hash 路由（`#/library/abc/assets`）。
 *
 * 这是 `apiFetch` 与 `<img src>` 前缀的来源——刻意不依赖 React state，
 * 因为请求可能在任何组件之外发起。
 */
export function libraryIdFromLocation(): string | null {
  const { pathname, hash } = window.location;
  const path = hash.startsWith("#/") ? hash.slice(1) : pathname;
  return libraryIdFromPath(path);
}

function readStoredId(): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    // 隐私模式 / 禁用 localStorage：退化成"每次启动用默认库"。
    return null;
  }
}

interface LibraryState {
  /** 上次打开的库；仅用于 `/library` 的兜底落点。 */
  id: string | null;
  setLibrary: (id: string | null) => void;
}

export const useLibraryStore = create<LibraryState>((set) => ({
  id: readStoredId(),
  setLibrary: (id) => {
    try {
      if (id) {
        localStorage.setItem(STORAGE_KEY, id);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // 存不下就只在本次会话生效，不影响功能。
    }
    set({ id });
  },
}));

/** 请求前缀：地址里有库就用它，否则退回上次打开的库；都没有时留空（服务端落默认库）。 */
export function libraryPrefix(): string {
  const id = libraryIdFromLocation() ?? useLibraryStore.getState().id;
  return id ? `/${encodeURIComponent(id)}` : "";
}
