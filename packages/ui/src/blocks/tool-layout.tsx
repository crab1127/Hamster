import { type ReactNode } from "react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../components/resizable"
import { cn } from "@hdm/ui/lib/utils";

export interface ToolLayoutProps {
  /** Tool title. */
  title?: string;
  /** Short tool description. */
  side?: ReactNode;
  /** Extra className. */
  className?: string;

  // ── Right panel - Additional content ──
  /** Extra content rendered below the file section on the right. */
  children?: ReactNode;

}



// ═══════════════════════════════════════════════════════════════════════
// ToolLayout
// ═══════════════════════════════════════════════════════════════════════

export function ToolLayout({
  title: _title,
  side,
  className,
  children,
}: ToolLayoutProps) {

  return (

    <ResizablePanelGroup
      orientation="horizontal" className={cn("flex h-full", className)}>
      <ResizablePanel >
            {/* <h2 className="p-2 pl-9 pt-[10px] text-base font-semibold text-foreground">{title}</h2> */}
        {children}       
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel  defaultSize={200} minSize={150}>
        {side}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
