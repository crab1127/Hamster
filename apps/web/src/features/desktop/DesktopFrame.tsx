import type { ReactNode } from "react";
import { isTauri } from "@/lib/env";
import { TitleBar } from "./TitleBar";

/**
 * 桌面端外壳：顶部自绘标题条 + 下方整块内容。
 *
 * 浏览器里原样返回 children，不引入任何额外布局节点，网页版的 `h-screen` 语义不变。
 */
export function DesktopFrame({ children }: { children: ReactNode }) {
  if (!isTauri()) {
    return <>{children}</>;
  }
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      <TitleBar />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
