import { useEffect, useState } from "react";
import { getApiBaseUrl } from "./client";

/**
 * 服务端基址（异步）。缩略图 `<img src>` 需要同步字符串，所以单独给一个 hook：
 * 未就绪时渲染骨架，不要在这里拼 `undefined/api/...`。
 */
export function useApiBaseUrl(): string | undefined {
  const [baseUrl, setBaseUrl] = useState<string>();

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

  return baseUrl;
}
