import { invoke } from "@tauri-apps/api/core";
import type { EchoRequest, EchoResponse, HealthResponse } from "./types";

const API_PREFIX = "/api";

let baseUrlPromise: Promise<string> | undefined;

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Tauri 里地址由壳进程分配（随机端口），浏览器里走 Vite proxy 或 VITE_API_BASE_URL。
 * 前端不关心服务端是内嵌的还是独立部署的。
 */
export function getApiBaseUrl(): Promise<string> {
  if (!baseUrlPromise) {
    baseUrlPromise = (
      isTauri()
        ? invoke<string>("get_server_url")
        : Promise.resolve(import.meta.env.VITE_API_BASE_URL ?? "")
    ).then((url) => url.replace(/\/+$/, ""));
  }
  return baseUrlPromise;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const baseUrl = await getApiBaseUrl();
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  if (!response.ok) {
    throw new Error(`API ${response.status} ${response.statusText}: ${path}`);
  }
  return (await response.json()) as T;
}

export const api = {
  health: () => apiFetch<HealthResponse>(`${API_PREFIX}/health`),
  echo: (message: string) =>
    apiFetch<EchoResponse>(`${API_PREFIX}/echo`, {
      method: "POST",
      body: JSON.stringify({ message } satisfies EchoRequest),
    }),
};
