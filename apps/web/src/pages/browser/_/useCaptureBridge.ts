import { translate } from "@/i18n";
/** 页内工具：整页/区域截图、剪藏 ↔ 主窗桥接。 */

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/env";
import { collectApi, webAssetsApi } from "@/api/assets";
import type { ClipImageRef } from "@/api/types";
import { knownWebTabId, sameOriginAsTab } from "./tabGuards";

const MAX_CAPTURE_HEIGHT = 30_000;
const STEP_DELAY_MS = 400;
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
const RPC_TIMEOUT_MS = 120_000;

interface CaptureRequest {
  label: string;
  pageUrl?: string;
  title?: string;
}

interface ClipRequest {
  label: string;
  pageUrl: string;
  title?: string;
  markdown: string;
  images?: ClipImageRef[];
}

interface TextRequest {
  label: string;
  pageUrl?: string;
  title?: string;
  content: string;
}

interface CaptureMetrics {
  scrollY: number;
  viewportHeight: number;
  viewportWidth: number;
  pageHeight: number;
  dpr: number;
  scrollable: boolean;
}

interface CaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

interface RpcReply {
  id: string;
  ok: boolean;
  error?: string;
  result?: unknown;
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingRpc = new Map<string, Pending>();

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function replyScript(message: string, ok: boolean) {
  const payload = JSON.stringify({ ok, message });
  return `try{window.__HDM_TOOL_RESULT__&&window.__HDM_TOOL_RESULT__(${payload})}catch(e){}`;
}

async function evalIn(label: string, script: string) {
  await invoke("eval_in_webview", { label, script });
}

async function rpc<T>(label: string, op: string, args?: unknown): Promise<T> {
  const id = crypto.randomUUID();
  const payload = JSON.stringify({ id, op, args: args ?? null });
  const result = await new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRpc.delete(id);
      reject(new Error(translate("页面操作超时：{{p0}}", { p0: op })));
    }, RPC_TIMEOUT_MS);
    pendingRpc.set(id, { resolve, reject, timer });
    void evalIn(
      label,
      `try{window.__HDM_CAPTURE_RPC__&&window.__HDM_CAPTURE_RPC__(${payload})}catch(e){window.__TAURI__&&window.__TAURI__.event&&window.__TAURI__.event.emit('capture-rpc-reply',{id:${JSON.stringify(id)},ok:false,error:String(e)})}`,
    ).catch((err) => {
      const p = pendingRpc.get(id);
      if (!p) return;
      clearTimeout(p.timer);
      pendingRpc.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
  return result as T;
}

function b64ToBlob(b64: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: "image/png" });
}

async function captureFrame(label: string): Promise<Blob> {
  const b64 = await invoke<string>("capture_webview_png", { label });
  return b64ToBlob(b64);
}

async function stitchFullPage(label: string): Promise<Blob> {
  await rpc(label, "setVisible", false);
  let metrics: CaptureMetrics;
  try {
    metrics = await rpc<CaptureMetrics>(label, "prepare");
  } catch (err) {
    await rpc(label, "setVisible", true).catch(() => {});
    throw err;
  }

  const limit = Math.min(metrics.pageHeight, MAX_CAPTURE_HEIGHT);
  const step = Math.max(1, metrics.viewportHeight);
  let canvas: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  let previousY = -1;
  let frames = 0;

  try {
    if (!metrics.scrollable) {
      await delay(STEP_DELAY_MS);
      const blob = await captureFrame(label);
      const bitmap = await createImageBitmap(blob);
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      ctx = canvas.getContext("2d");
      if (!ctx) {
        bitmap.close();
        throw new Error(translate("无法创建画布"));
      }
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      frames = 1;
    } else {
      let top = 0;
      while (top < limit) {
        const scrollY = await rpc<number>(label, "scroll", { top });
        if (scrollY <= previousY) break;
        await delay(STEP_DELAY_MS);
        const blob = await captureFrame(label);
        const bitmap = await createImageBitmap(blob);
        if (!canvas || !ctx) {
          canvas = new OffscreenCanvas(
            bitmap.width,
            Math.max(1, Math.round(limit * metrics.dpr)),
          );
          ctx = canvas.getContext("2d");
          if (!ctx) {
            bitmap.close();
            throw new Error(translate("无法创建画布"));
          }
        }
        const offset = Math.round(scrollY * metrics.dpr);
        ctx.drawImage(bitmap, 0, Math.min(offset, canvas.height - bitmap.height));
        bitmap.close();
        frames += 1;
        previousY = scrollY;
        if (scrollY + step >= limit) break;
        top = scrollY + step;
      }
    }
  } finally {
    await rpc(label, "restore").catch(() => {});
    await rpc(label, "setVisible", true).catch(() => {});
  }

  if (!canvas || frames === 0) throw new Error(translate("没有截到任何画面"));
  return canvas.convertToBlob({ type: "image/png" });
}

async function captureRegion(label: string): Promise<Blob> {
  await rpc(label, "setVisible", false);
  await delay(80);
  let frame: Blob;
  try {
    frame = await captureFrame(label);
  } catch (err) {
    await rpc(label, "setVisible", true).catch(() => {});
    throw err;
  }

  let region: CaptureRegion;
  try {
    region = await rpc<CaptureRegion>(label, "selectRegion");
  } catch (err) {
    await rpc(label, "setVisible", true).catch(() => {});
    throw err;
  }

  await rpc(label, "setVisible", true).catch(() => {});

  const bitmap = await createImageBitmap(frame);
  const sx = Math.min(Math.round(region.x * region.dpr), Math.max(0, bitmap.width - 1));
  const sy = Math.min(Math.round(region.y * region.dpr), Math.max(0, bitmap.height - 1));
  const width = Math.max(1, Math.min(Math.round(region.width * region.dpr), bitmap.width - sx));
  const height = Math.max(
    1,
    Math.min(Math.round(region.height * region.dpr), bitmap.height - sy),
  );
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error(translate("无法创建画布"));
  }
  ctx.drawImage(bitmap, sx, sy, width, height, 0, 0, width, height);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/png" });
}

function blobToBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
    }
    return btoa(binary);
  });
}

async function uploadShot(
  blob: Blob,
  kind: "page" | "region",
  pageUrl?: string,
  title?: string,
) {
  if (blob.size > MAX_UPLOAD_BYTES) {
    throw new Error(
      translate("截图 {{p0}}MB，超过 32MB 上限", { p0: Math.round(blob.size / 1024 / 1024) }),
    );
  }
  // 截图也走任务：前端拿 base64，后端建 screenshot 任务并由 runner 落库。
  const base64 = await blobToBase64(blob);
  await collectApi.create({
    kind: "screenshot",
    selection: {
      base64,
      shot_kind: kind,
      page_url: pageUrl,
      title,
    },
  });
  return translate("截图已加入任务");
}

export function useCaptureBridge() {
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
      listen<RpcReply>("capture-rpc-reply", (event) => {
        const payload = event.payload;
        if (!payload?.id) return;
        const pending = pendingRpc.get(payload.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingRpc.delete(payload.id);
        if (payload.ok) pending.resolve(payload.result);
        else pending.reject(new Error(payload.error || translate("页面操作失败")));
      }),
    );

    track(
      listen<CaptureRequest>("capture-page-request", (event) => {
        const req = event.payload;
        if (!req?.label) return;
        const tabId = knownWebTabId(req.label);
        if (!tabId) return;
        if (req.pageUrl && !sameOriginAsTab(tabId, req.pageUrl)) return;
        void stitchFullPage(req.label)
          .then((blob) => uploadShot(blob, "page", req.pageUrl, req.title))
          .then((message) => evalIn(req.label, replyScript(message, true)))
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            void evalIn(req.label, replyScript(message, false));
          });
      }),
    );

    track(
      listen<CaptureRequest>("capture-region-request", (event) => {
        const req = event.payload;
        if (!req?.label) return;
        const tabId = knownWebTabId(req.label);
        if (!tabId) return;
        if (req.pageUrl && !sameOriginAsTab(tabId, req.pageUrl)) return;
        void captureRegion(req.label)
          .then((blob) => uploadShot(blob, "region", req.pageUrl, req.title))
          .then((message) => evalIn(req.label, replyScript(message, true)))
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            void evalIn(req.label, replyScript(message, false));
          });
      }),
    );

    track(
      listen<ClipRequest>("clip-request", (event) => {
        const req = event.payload;
        if (!req?.label || !req.pageUrl || !req.markdown) return;
        const tabId = knownWebTabId(req.label);
        if (!tabId || !sameOriginAsTab(tabId, req.pageUrl)) return;
        void webAssetsApi
          .createClip({
            url: req.pageUrl,
            title: req.title,
            markdown: req.markdown,
            images: req.images,
          })
          .then((res) => {
            const message = res.deduped
              ? translate("页面已更新剪藏")
              : translate("已剪藏（图 {{p0}}）", { p0: res.images_saved });
            return evalIn(req.label, replyScript(message, true));
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            void evalIn(req.label, replyScript(message, false));
          });
      }),
    );

    track(
      listen<TextRequest>("text-request", (event) => {
        const req = event.payload;
        if (!req?.label || !req.content?.trim()) return;
        const tabId = knownWebTabId(req.label);
        if (!tabId) return;
        if (req.pageUrl && !sameOriginAsTab(tabId, req.pageUrl)) return;
        void webAssetsApi
          .createText({
            url: req.pageUrl,
            title: req.title,
            content: req.content.trim(),
          })
          .then((res) => {
            const message = res.deduped ? translate("这段已在素材库") : translate("已保存摘录");
            return evalIn(req.label, replyScript(message, true));
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            void evalIn(req.label, replyScript(message, false));
          });
      }),
    );

    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
      for (const [, p] of pendingRpc) {
        clearTimeout(p.timer);
        p.reject(new Error("bridge disposed"));
      }
      pendingRpc.clear();
    };
  }, []);
}
