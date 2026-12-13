import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { getApiBaseUrl } from "./client";
import { libraryIdFromPath, useLibraryStore } from "@/store/libraryStore";

/**
 * 静态资源基址（异步 + 带库前缀）。
 *
 * 缩略图 `<img src>` / `<video src>` / `EventSource` 需要同步字符串，
 * 所以单独给一个 hook：未就绪时渲染骨架，不要在这里拼 `undefined/api/...`。
 *
 * 前缀取**当前路由**的库（迭代 43 / D-094），而不是 localStorage：
 * 同一个页面在切库动画/后退时不会出现「图还是上一个库的」。
 * 返回形如 `http://127.0.0.1:18321/<library_id>`。
 */
export function useApiBaseUrl(): string | undefined {
  const [baseUrl, setBaseUrl] = useState<string>();
  const { pathname } = useLocation();
  const stored = useLibraryStore((state) => state.id);
  const libraryId = useMemo(
    () => libraryIdFromPath(pathname) ?? stored,
    [pathname, stored],
  );

  useEffect(() => {
    let alive = true;
    getApiBaseUrl()
      .then((url) => {
        if (alive) {
          setBaseUrl(url);
        }
      })
      .catch(() => {
        // 服务端没起来时留空，由列表的错误态统一提示。
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!baseUrl) {
    return undefined;
  }
  return libraryId ? `${baseUrl}/${encodeURIComponent(libraryId)}` : baseUrl;
}
