import { translate } from "@/i18n";
/** 页内嗅探/解析浮层 ↔ 主窗 API 桥接。 */

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";
import { collectApi } from "@/api/assets";
import type { CreateTaskRequest, ProbeResponseDTO } from "@/api/types";
import { knownWebTabId } from "./tabGuards";

interface SniffIngestRequest {
  label: string;
  /** 状态回填用的 URL（与页内卡片 key 对应）。 */
  url: string;
  /** 新契约建任务请求（页内直接拼好，主窗只负责提交）。 */
  request: CreateTaskRequest;
}

interface SniffProbeRequest {
  label: string;
  url: string;
  pageUrl?: string;
  cookie?: string;
}

async function ingest(req: SniffIngestRequest): Promise<{ ok: boolean; message: string }> {
  try {
    await collectApi.create(req.request);
    return {
      ok: true,
      message:
        req.request.kind === "ytdlp"
          ? translate("已加入 yt-dlp 下载")
          : req.request.kind === "live"
            ? translate("已加入直播录制")
            : req.request.kind === "gallery_dl"
              ? translate("已加入图集下载")
              : req.request.kind === "screenshot"
                ? translate("截图已加入任务")
                : translate("已加入下载队列"),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message };
  }
}

function ingestReplyScript(url: string, ok: boolean, message: string): string {
  const payload = JSON.stringify({ url, ok, message });
  return `try{window.__HDM_SNIFF_INGEST_RESULT__&&window.__HDM_SNIFF_INGEST_RESULT__(${payload})}catch(e){}`;
}

function probeReplyScript(
  url: string,
  ok: boolean,
  message: string,
  result: ProbeResponseDTO | null,
): string {
  const payload = JSON.stringify({ url, ok, message, result });
  return `try{window.__HDM_SNIFF_PROBE_RESULT__&&window.__HDM_SNIFF_PROBE_RESULT__(${payload})}catch(e){}`;
}

/** 在浏览器模块挂载期间注册。 */
export function useSniffIngest() {
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const track = (p: Promise<UnlistenFn>) => {
      void p.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });
    };

    track(
      listen<SniffIngestRequest>("sniff-ingest-request", (event) => {
        const payload = event.payload;
        if (!payload?.url || !payload.label) return;
        // 只接受仍打开的浏览器标签发出的事件
        if (!knownWebTabId(payload.label)) return;
        void ingest(payload).then((result) => {
          void invoke("eval_in_webview", {
            label: payload.label,
            script: ingestReplyScript(payload.url, result.ok, result.message),
          }).catch(() => {});
        });
      }),
    );

    track(
      listen<SniffProbeRequest>("sniff-probe-request", (event) => {
        const payload = event.payload;
        if (!payload?.url || !payload.label) return;
        if (!knownWebTabId(payload.label)) return;
        void collectApi
          .probe({
            url: payload.url,
            referer: payload.pageUrl,
            cookie: payload.cookie,
          })
          .then((result) => {
            void invoke("eval_in_webview", {
              label: payload.label,
              script: probeReplyScript(payload.url, true, "ok", result),
            }).catch(() => {});
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            void invoke("eval_in_webview", {
              label: payload.label,
              script: probeReplyScript(payload.url, false, message, null),
            }).catch(() => {});
          });
      }),
    );

    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, []);
}
