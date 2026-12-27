import { translate } from "@/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { toast } from "@hdm/ui/components/toast";
import { isDesktop } from "@/lib/desktop";
import { useScanContext } from "./ScanProvider";

/** 悬停时最多列出几个名字，其余折成「等 N 项」，避免遮罩被长路径撑破。 */
const MAX_LISTED = 3;

export interface FileDropState {
  /** 是否正有文件悬停在窗口上（显示遮罩）。 */
  active: boolean;
  /** 桌面端 `enter` 事件能提前拿到路径，浏览器端恒为空。 */
  paths: string[];
}

export interface UseFileDropResult extends FileDropState {
  /** 悬停项的可读描述，如「a.png、b 等 4 项」；无路径时为空串。 */
  preview: string;
}

/** 画布页自己接管系统文件拖入（需要落点坐标），全局遮罩与扫描让位。 */
function isBoardRoute(): boolean {
  // Tauri 用 HashRouter，路径在 hash 里；浏览器预览用 BrowserRouter，路径在 pathname 里。
  const href = `${window.location.pathname}${window.location.hash}`;
  return /\/boards\/[^/?#]+/.test(href);
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function describePaths(paths: string[]): string {
  if (paths.length === 0) {
    return "";
  }
  const listed = paths.slice(0, MAX_LISTED).map(baseName).join("、");
  return paths.length > MAX_LISTED ? translate("{{p0}} 等 {{p1}} 项", { p0: listed, p1: paths.length }) : listed;
}

/**
 * 把系统里拖进来的文件/文件夹接到「扫描入库」这条既有链路上。
 *
 * 两条实现路径必须分开：
 * - 桌面端（Tauri）开了 `dragDropEnabled`，操作系统级拖拽由 Rust 侧接管，
 *   网页收不到 HTML5 的 `drop`，只能订阅 `onDragDropEvent` 才拿得到真实路径；
 * - 浏览器（验收/调试）拿不到路径（`File.path` 是 Electron 专有），
 *   所以只做遮罩反馈 + 明确告知需要桌面端，不假装成功。
 *
 * 内部拖拽（素材卡片 → 文件夹树）走的是 `HDM_ASSET_IDS_MIME`，不带 `Files`，
 * 两种拖拽因此不会互相误触发。
 *
 * 系统文件拖入走 `auto` 模式：拖进来的是单文件 → `copy` 复制进库内 `assets/`；
 * 是文件夹 → `index` 原位索引（整目录通常已在用户整理好的位置，不重复占盘）。
 * 前端拿不到拖拽项是文件还是目录（Tauri 只给路径字符串），分流在服务端 start_scan 做。
 * 去重仍由服务端按 fast_hash 处理，重复素材不会重复复制。
 */
export function useFileDrop(): UseFileDropResult {
  const { scanning, startScan } = useScanContext();
  const [state, setState] = useState<FileDropState>({ active: false, paths: [] });

  // 回调里要判断「是否已有扫描在跑」，用 ref 传值避免因 scanning 变化反复重订阅。
  const scanningRef = useRef(scanning);
  useEffect(() => {
    scanningRef.current = scanning;
  }, [scanning]);

  /** 同一次拖拽可能连发多次事件，800ms 内只接受一次，防止重复发起扫描。 */
  const lastDropRef = useRef(0);

  const reset = useCallback(() => {
    setState({ active: false, paths: [] });
  }, []);

  const handleDrop = useCallback(
    async (paths: string[]) => {
      if (isBoardRoute()) return;
      const cleaned = paths.map((path) => path.trim()).filter((path) => path.length > 0);
      if (cleaned.length === 0) {
        return;
      }
      const now = Date.now();
      if (now - lastDropRef.current < 800) {
        return;
      }
      lastDropRef.current = now;
      if (scanningRef.current) {
        toast.add({
          title: translate("已有扫描在进行中"),
          description: translate("等当前扫描结束后再拖入"),
          type: "error",
        });
        return;
      }
      // auto：服务端按每个根的类型决定——单文件 copy 进库、文件夹 index 原位索引。
      // 进度与完成提示交给 ScanToast，这里不重复提示。
      await startScan(cleaned, "auto");
    },
    [startScan],
  );

  // 桌面端：订阅 Tauri 的系统级拖拽事件。
  useEffect(() => {
    if (!isDesktop()) {
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter") {
          setState({ active: true, paths: payload.paths ?? [] });
          return;
        }
        if (payload.type === "drop") {
          reset();
          void handleDrop(payload.paths ?? []);
          return;
        }
        if (payload.type === "leave") {
          reset();
        }
        // `over` 只是光标移动，遮罩状态不需要跟着变。
      })
      .then((off) => {
        if (disposed) {
          off();
        } else {
          unlisten = off;
        }
      })
      .catch((error: unknown) => {
        console.warn(translate("订阅文件拖拽失败"), error);
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleDrop, reset]);

  // 浏览器端：只做反馈，不落库。
  useEffect(() => {
    if (isDesktop()) {
      return;
    }

    const carriesFiles = (event: globalThis.DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      return types ? Array.from(types).includes("Files") : false;
    };

    const onDragEnter = (event: globalThis.DragEvent) => {
      if (isBoardRoute() || !carriesFiles(event)) {
        return;
      }
      event.preventDefault();
      setState({ active: true, paths: [] });
    };

    const onDragOver = (event: globalThis.DragEvent) => {
      if (isBoardRoute() || !carriesFiles(event)) {
        return;
      }
      // 必须无条件阻止默认行为，否则浏览器会把「拖入」当成导航到该文件。
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };

    const onDragLeave = (event: globalThis.DragEvent) => {
      if (isBoardRoute() || !carriesFiles(event)) {
        return;
      }
      // 只有真正离开窗口才复位，进入子元素时 relatedTarget 不为空。
      if (event.relatedTarget === null) {
        reset();
      }
    };

    const onDrop = (event: globalThis.DragEvent) => {
      if (isBoardRoute() || !carriesFiles(event)) {
        return;
      }
      event.preventDefault();
      reset();
      toast.add({
        title: translate("浏览器预览读不到本地文件路径"),
        description: translate("拖拽添加需要桌面端运行；网页里请在左侧边栏添加监控文件夹"),
        type: "error",
      });
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);

    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [reset]);

  return { ...state, preview: describePaths(state.paths) };
}
