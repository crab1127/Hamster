import { translate } from "@/i18n";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ExternalLink,
  FileText,
  Globe2,
  Image as ImageIcon,
  Loader2,
  Square,
  SquareDashed,
  X,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { PreviewBody, resolvePreview } from "@hdm/preview";
import type { BoardNodeDTO } from "@/api/types";
import { useAsset } from "./hooks";
import { toPreviewAsset } from "./previewAsset";
import { resolveBoardColor, type BoardShapeKind } from "./boardUtils";

interface BoardNodeModalProps {
  node: BoardNodeDTO;
  baseUrl?: string;
  readOnly: boolean;
  onClose: () => void;
  onSaveText: (nodeId: string, text: string) => void;
}

function shapeLabel(kind?: string | null): string {
  if (kind === "ellipse") return translate("椭圆");
  if (kind === "diamond") return translate("菱形");
  return translate("矩形");
}

function heading(node: BoardNodeDTO): { title: string; subtitle: string } {
  if (node.type === "text") {
    const title =
      node.variant === "note"
        ? translate("便签")
        : node.variant === "plain"
          ? translate("文本")
          : translate("文本卡片");
    const line = (node.text ?? "").trim().split("\n")[0] ?? "";
    return { title, subtitle: line || translate("空白卡片") };
  }
  if (node.type === "group") {
    return { title: (node.text ?? "").trim() || translate("分组"), subtitle: translate("分组") };
  }
  if (node.type === "shape") {
    return {
      title: (node.text ?? "").trim() || shapeLabel(node.shape_kind),
      subtitle: shapeLabel(node.shape_kind),
    };
  }
  if (node.type === "link") {
    return {
      title: node.asset?.file_name ?? translate("链接已删除"),
      subtitle: node.asset?.source_url ?? translate("链接"),
    };
  }
  const asset = node.asset;
  const meta = [
    asset?.extension?.toUpperCase(),
    asset?.width && asset?.height ? `${asset.width}×${asset.height}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    title: asset?.file_name ?? translate("素材已删除"),
    subtitle: meta || translate("素材"),
  };
}

function nodeIcon(node: BoardNodeDTO): ReactNode {
  if (node.type === "link") return <Globe2 className="size-4" aria-hidden />;
  if (node.type === "file") return <ImageIcon className="size-4" aria-hidden />;
  if (node.type === "group") return <SquareDashed className="size-4" aria-hidden />;
  if (node.type === "shape") return <Square className="size-4" aria-hidden />;
  return <FileText className="size-4" aria-hidden />;
}

function ModalFrame({
  node,
  onRequestClose,
  externalUrl,
  children,
  footer,
}: {
  node: BoardNodeDTO;
  onRequestClose: () => void;
  externalUrl?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { title, subtitle } = heading(node);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onRequestClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex h-[min(88vh,760px)] w-[min(92vw,1040px)] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            {nodeIcon(node)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold leading-5" title={title}>
              {title}
            </p>
            <p className="truncate text-[10px] leading-3 text-muted-foreground" title={subtitle}>
              {subtitle}
            </p>
          </div>
          {externalUrl && (
            <a
              href={externalUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={translate("打开链接")}
              title={translate("打开链接")}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("关闭")}
            title={translate("关闭")}
            onClick={onRequestClose}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </header>
        {children}
        {footer}
      </div>
    </div>
  );
}

function ModalShape({
  node,
  draft,
  readOnly,
  onChange,
}: {
  node: BoardNodeDTO;
  draft: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  const kind: BoardShapeKind =
    (node.shape_kind as BoardShapeKind | undefined) ?? "rect";
  const palette = resolveBoardColor(node.color);
  const fill = node.fill ?? palette.fill ?? "transparent";
  const stroke = node.stroke ?? palette.stroke ?? "var(--color-foreground)";
  const strokeWidth = Math.max(2, (node.stroke_width ?? 2) * 1.5);
  const padding =
    kind === "diamond"
      ? "px-[22%] py-[18%]"
      : kind === "ellipse"
        ? "px-[17%] py-[15%]"
        : "px-[9%] py-[9%]";
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
      <div className="relative aspect-[16/10] w-full max-w-[760px]">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full overflow-visible"
        >
          {kind === "ellipse" ? (
            <ellipse
              cx="50"
              cy="50"
              rx="49"
              ry="49"
              fill={fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              vectorEffect="non-scaling-stroke"
            />
          ) : kind === "diamond" ? (
            <polygon
              points="50,1 99,50 50,99 1,50"
              fill={fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              vectorEffect="non-scaling-stroke"
            />
          ) : (
            <rect
              x="1"
              y="1"
              width="98"
              height="98"
              rx="6"
              fill={fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        <textarea
          autoFocus={!readOnly}
          readOnly={readOnly}
          value={draft}
          placeholder={translate("写点什么…")}
          aria-label={translate("图形文字")}
          onChange={(event) => onChange(event.target.value)}
          className={
            "absolute inset-0 flex h-full w-full resize-none items-center justify-center bg-transparent text-center text-base font-medium leading-7 text-foreground outline-none " +
            padding
          }
        />
      </div>
    </div>
  );
}

/** 双击节点后的放大弹窗：文本/形状/分组可编辑，素材与链接复用大图预览。 */
export function BoardNodeModal({
  node,
  baseUrl,
  readOnly,
  onClose,
  onSaveText,
}: BoardNodeModalProps) {
  const editable =
    node.type === "text" || node.type === "shape" || node.type === "group";
  const [draft, setDraft] = useState(node.text ?? "");
  const [failed, setFailed] = useState(false);

  const assetId = node.asset?.id ?? null;
  const assetQuery = useAsset(assetId);
  const asset = assetQuery.data;
  const previewAsset = useMemo(
    () => (asset && baseUrl ? toPreviewAsset(asset, baseUrl) : null),
    [asset, baseUrl],
  );
  const descriptor = useMemo(
    () => (previewAsset ? resolvePreview(previewAsset) : null),
    [previewAsset],
  );

  const commitAndClose = useCallback(() => {
    if (editable) {
      const next = draft.trim();
      if (next !== (node.text ?? "").trim()) {
        onSaveText(node.id, next);
      }
    }
    onClose();
  }, [draft, editable, node.id, node.text, onClose, onSaveText]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        commitAndClose();
        return;
      }
      if (
        editable &&
        event.key === "Enter" &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        event.stopPropagation();
        commitAndClose();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [commitAndClose, editable]);

  const footer = (
    <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/30 px-4 py-2.5">
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
        {editable
          ? translate("关闭即保存")
          : (node.asset?.source_url ?? node.asset?.extension?.toUpperCase() ?? "")}
      </span>
      <Button size="sm" onClick={commitAndClose}>
        {readOnly || !editable ? translate("关闭") : translate("完成")}
      </Button>
    </footer>
  );

  if (!editable) {
    const externalUrl =
      node.type === "link"
        ? (asset?.file_path ?? node.asset?.source_url ?? undefined)
        : undefined;
    return (
      <ModalFrame
        node={node}
        onRequestClose={commitAndClose}
        externalUrl={externalUrl}
        footer={footer}
      >
        <div className="relative min-h-0 flex-1 overflow-hidden bg-neutral-950">
          {!node.asset ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-white/60">
              {node.type === "link" ? translate("链接已删除") : translate("素材已删除")}
            </div>
          ) : assetQuery.isLoading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-white/60">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {translate("加载素材中…")}
            </div>
          ) : assetQuery.isError || !asset ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-white/60">
              {translate("素材加载失败")}
            </div>
          ) : previewAsset ? (
            <PreviewBody
              asset={previewAsset}
              descriptor={descriptor}
              failed={failed}
              onFail={() => setFailed(true)}
              onOpenExternal={(item) => {
                const href = item.externalUrl ?? item.url;
                if (href) window.open(href, "_blank", "noreferrer");
              }}
            />
          ) : (
            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-white/60">
              {translate("无法预览该素材")}
            </div>
          )}
        </div>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame node={node} onRequestClose={commitAndClose} footer={footer}>
      {node.type === "text" && (
        <div className="flex min-h-0 flex-1 flex-col p-4">
          <textarea
            autoFocus={!readOnly}
            readOnly={readOnly}
            value={draft}
            placeholder={translate("空白卡片")}
            aria-label={translate("节点内容")}
            onChange={(event) => setDraft(event.target.value)}
            className="min-h-0 flex-1 resize-none rounded-xl border border-border bg-background p-4 text-sm leading-6 outline-none focus-visible:border-ring"
          />
        </div>
      )}
      {node.type === "shape" && (
        <ModalShape
          node={node}
          draft={draft}
          readOnly={readOnly}
          onChange={setDraft}
        />
      )}
      {node.type === "group" && (
        <div className="flex min-h-0 flex-1 flex-col p-5">
          <div
            className="flex min-h-0 flex-1 flex-col rounded-2xl border-2 border-dashed border-border p-4"
            style={(() => {
              const palette = resolveBoardColor(node.color);
              return palette.stroke
                ? { borderColor: palette.stroke, backgroundColor: palette.fill }
                : undefined;
            })()}
          >
            <textarea
              autoFocus={!readOnly}
              readOnly={readOnly}
              value={draft}
              placeholder={translate("分组名称…")}
              aria-label={translate("分组名称")}
              onChange={(event) => setDraft(event.target.value)}
              className="h-24 w-full shrink-0 resize-none bg-transparent text-lg font-semibold leading-7 outline-none"
            />
            <p className="mt-2 text-[11px] text-muted-foreground">
              {translate("分组框沉在画布节点下方，用来圈起一组相关素材。")}
            </p>
          </div>
        </div>
      )}
    </ModalFrame>
  );
}
