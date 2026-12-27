import { translate } from "@/i18n";
import { Fragment } from "react";
import {
  ArrowUpRight,
  Circle,
  Diamond,
  Hand,
  Image as ImageIcon,
  Link2,
  MousePointer2,
  Square,
  SquareDashed,
  StickyNote,
  Type,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import type { BoardShapeKind, BoardTool } from "./boardUtils";

interface BoardToolbarProps {
  tool: BoardTool;
  shapeKind: BoardShapeKind;
  readOnly: boolean;
  assetsOpen?: boolean;
  onToolChange: (tool: BoardTool) => void;
  onShapeKindChange: (kind: BoardShapeKind) => void;
  onOpenAssets: () => void;
  onAddLink: () => void;
}

const TOOLS: {
  id: BoardTool;
  label: string;
  shortcut: string;
  Icon: typeof MousePointer2;
}[] = [
  { id: "select", label: "选择", shortcut: "V", Icon: MousePointer2 },
  { id: "pan", label: "抓手", shortcut: "H", Icon: Hand },
  { id: "text", label: "文本卡片", shortcut: "T", Icon: Type },
  { id: "note", label: "便签", shortcut: "N", Icon: StickyNote },
  { id: "group", label: "分组", shortcut: "G", Icon: SquareDashed },
  { id: "shape", label: "形状", shortcut: "R", Icon: Square },
  { id: "free-arrow", label: "自由箭头", shortcut: "A", Icon: ArrowUpRight },
];

const SHAPES: { id: BoardShapeKind; label: string; Icon: typeof Square }[] = [
  { id: "rect", label: "矩形", Icon: Square },
  { id: "ellipse", label: "椭圆", Icon: Circle },
  { id: "diamond", label: "菱形", Icon: Diamond },
];

const TOOL_BASE = "rounded-lg transition-colors disabled:opacity-40";
const TOOL_ACTIVE = "bg-primary/15 text-primary hover:bg-primary/20";
const TOOL_IDLE =
  "text-muted-foreground hover:bg-muted hover:text-foreground";
const DIVIDER = <span className="mx-1 h-5 w-px bg-border" aria-hidden />;

/** 底部悬浮工具条：选工具 → 画布上点/拖落位 → 自动回选择态；形状子项并入同一条。 */
export function BoardToolbar({
  tool,
  shapeKind,
  readOnly,
  assetsOpen,
  onToolChange,
  onShapeKindChange,
  onOpenAssets,
  onAddLink,
}: BoardToolbarProps) {
  const shapeActive = tool === "shape";
  return (
    <div
      role="toolbar"
      aria-label={translate("画布工具")}
      className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-2xl border border-border/80 bg-background/95 px-1.5 py-1 shadow-lg backdrop-blur"
    >
      {TOOLS.map(({ id, label, shortcut, Icon }) => {
        const disabled = readOnly && id !== "select" && id !== "pan";
        const active = tool === id;
        return (
          <Fragment key={id}>
            {id === "text" && DIVIDER}
            {id === "group" && (
              <>
                {DIVIDER}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={readOnly}
                  aria-pressed={Boolean(assetsOpen)}
                  aria-label={translate("素材抽屉")}
                  title={`${translate("素材抽屉")} (/)`}
                  onClick={onOpenAssets}
                  className={`${TOOL_BASE} ${assetsOpen ? TOOL_ACTIVE : TOOL_IDLE}`}
                >
                  <ImageIcon className="size-4" aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={readOnly}
                  aria-haspopup="dialog"
                  aria-label={translate("添加链接节点")}
                  title={`${translate("添加链接节点")} (L)`}
                  onClick={onAddLink}
                  className={`${TOOL_BASE} ${TOOL_IDLE}`}
                >
                  <Link2 className="size-4" aria-hidden />
                </Button>
                {DIVIDER}
              </>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              aria-pressed={active}
              aria-label={translate(label)}
              title={`${translate(label)} (${shortcut})`}
              onClick={() => onToolChange(id)}
              className={`${TOOL_BASE} ${active ? TOOL_ACTIVE : TOOL_IDLE}`}
            >
              <Icon className="size-4" aria-hidden />
            </Button>
          </Fragment>
        );
      })}
      {shapeActive && !readOnly && (
        <>
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          {SHAPES.map(({ id, label, Icon }) => {
            const active = shapeKind === id;
            return (
              <Button
                key={id}
                variant="ghost"
                size="icon-sm"
                aria-pressed={active}
                aria-label={translate(label)}
                title={translate(label)}
                onClick={() => onShapeKindChange(id)}
                className={`${TOOL_BASE} ${active ? TOOL_ACTIVE : TOOL_IDLE}`}
              >
                <Icon className="size-3.5" aria-hidden />
              </Button>
            );
          })}
        </>
      )}
    </div>
  );
}
