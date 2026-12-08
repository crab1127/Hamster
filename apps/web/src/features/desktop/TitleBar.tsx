import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Layers, Minus, Square, X } from "lucide-react";

/**
 * 自绘标题条：替代 Windows 原生标题栏。
 *
 * 窗口在 `tauri.conf.json` 里设了 `decorations: false`，标题栏、最小化/最大化/关闭
 * 全由这里画。拖拽靠 `data-tauri-drag-region`（Tauri 内部监听 mousedown 调
 * `startDragging`，双击自动最大化/还原），所以按钮区不能带这个属性。
 *
 * 只在 Tauri 里渲染，浏览器下由 `DesktopFrame` 直接跳过。
 */

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

function WindowButton({
  label,
  danger,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      // 按钮不能被拖拽区吞掉事件，这里显式不带 data-tauri-drag-region。
      className={`flex h-9 w-[46px] items-center justify-center text-muted-foreground transition-colors ${
        danger
          ? "hover:bg-[#e81123] hover:text-white"
          : "hover:bg-sidebar-accent hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

export function TitleBar() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let alive = true;
    let unlisten: (() => void) | undefined;

    void win.isMaximized().then((value) => {
      if (alive) {
        setMaximized(value);
      }
    });
    // 最大化状态也受系统快捷键 / 双击拖拽区影响，统一听窗口尺寸变化再回读。
    void win
      .onResized(() => {
        void win.isMaximized().then((value) => {
          if (alive) {
            setMaximized(value);
          }
        });
      })
      .then((fn) => {
        if (alive) {
          unlisten = fn;
        } else {
          fn();
        }
      });

    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const minimize = useCallback(() => {
    void getCurrentWindow().minimize();
  }, []);
  const toggleMaximize = useCallback(() => {
    void getCurrentWindow().toggleMaximize();
  }, []);
  const close = useCallback(() => {
    void getCurrentWindow().close();
  }, []);

  return (
    <header
      data-tauri-drag-region="deep"
      className="flex h-9 shrink-0 select-none items-center border-b border-sidebar-border bg-sidebar pl-3 text-sidebar-foreground"
    >
      {/* 双击整条标题栏由 Tauri 内部处理成最大化/还原。 */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="grid size-[22px] shrink-0 place-items-center rounded-md bg-gradient-to-br from-primary to-primary/70 text-primary-foreground">
          <Layers className="size-3.5" aria-hidden />
        </div>
        <span className="truncate text-[12px] font-semibold tracking-tight">
          HDM Assets
        </span>
      </div>

      <div className={`flex shrink-0 items-center ${isMac ? "pr-2" : ""}`}>
        <WindowButton label="最小化" onClick={minimize}>
          <Minus className="size-4" aria-hidden />
        </WindowButton>
        <WindowButton label={maximized ? "向下还原" : "最大化"} onClick={toggleMaximize}>
          {maximized ? (
            <Copy className="size-3.5 -scale-x-100" aria-hidden />
          ) : (
            <Square className="size-3" aria-hidden />
          )}
        </WindowButton>
        <WindowButton label="关闭" danger onClick={close}>
          <X className="size-4" aria-hidden />
        </WindowButton>
      </div>
    </header>
  );
}
