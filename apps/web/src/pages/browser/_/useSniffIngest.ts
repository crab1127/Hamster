import { translate } from "@/i18n";
/** 页内嗅探/解析浮层 ↔ 主窗 API 桥接。 */

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";
import { collectApi, importApi } from "@/api/assets";
import type { ProbeResultDTO } from "@/api/types";

interface SniffIngestRequest {
  label: string;
  url: string;
  type: string;
  name?: string;
  pageUrl?: string;
  formatId?: string;
  thumbnailUrl?: string;
  probeRoute?: string;
}

interface SniffProbeRequest {
  label: string;
  url: string;
  pageUrl?: string;
}

async function ingest(req: SniffIngestRequest): Promise<{ ok: boolean; message: string }> {
  const kind = (req.type || "").toLowerCase();
  const route = (req.probeRoute || "").toLowerCase();
  try {
    // 图片 / probe 的 import 路由：同步 HTTP 入库
    if (kind === "img" || kind === "image" || route === "import") {
      const res = await importApi.fromUrl({
        url: req.url,
        referer: req.pageUrl,
        file_name: req.name,
      });
      return {
        ok: true,
        message: res.deduped ? translate("已在库中") : translate("已入库"),
      };
    }

    // 解析结果带 formatId → yt-dlp；嗅探音视频直链 → auto（HTTP/aria2）
    const hasFormat = Boolean(req.formatId?.trim());
    const engine = hasFormat ? "ytdlp" : "auto";
    await collectApi.create({
      url: req.url,
      title: req.name,
      thumbnail_url: req.thumbnailUrl,
      format_id: req.formatId,
      engine,
      referer: req.pageUrl,
      hint: kind === "video" || kind === "audio" ? kind : undefined,
    });
    return {
      ok: true,
      message: hasFormat ? translate("已加入 yt-dlp 下载") : translate("已加入下载队列"),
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
  result: ProbeResultDTO | null,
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
        void collectApi
          .probe({
            url: payload.url,
            referer: payload.pageUrl,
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
