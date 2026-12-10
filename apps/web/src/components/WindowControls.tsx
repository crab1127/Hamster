import { useCallback, useEffect, useState } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { isTauri } from "@/lib/env";
import { cn } from "cn";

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
      // 不能放在拖拽区上，否则点不到。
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

/**
 * 窗口最小化 / 最大化 / 关闭。
 * 仅 Tauri（`decorations: false`）需要；浏览器端不渲染。
 */
export function WindowControls({className}: {className?: string}) {
  const [maximized, setMaximized] = useState(false);
  const desktop = isTauri();

  useEffect(() => {
    if (!desktop) return;

    let alive = true;
    let unlisten: (() => void) | undefined;

    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      void win.isMaximized().then((value) => {
        if (alive) setMaximized(value);
      });
      void win
        .onResized(() => {
          void win.isMaximized().then((value) => {
            if (alive) setMaximized(value);
          });
        })
        .then((fn) => {
          if (alive) unlisten = fn;
          else fn();
        });
    });

    return () => {
      alive = false;
      unlisten?.();
    };
  }, [desktop]);

  const minimize = useCallback(() => {
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      void getCurrentWindow().minimize();
    });
  }, []);
  const toggleMaximize = useCallback(() => {
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      void getCurrentWindow().toggleMaximize();
    });
  }, []);
  const close = useCallback(() => {
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      void getCurrentWindow().close();
    });
  }, []);

  if (!desktop) return null;

  return (
    <div className={cn(`flex shrink-0 items-center`, className)}>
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
  );
}
