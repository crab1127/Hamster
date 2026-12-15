import { translate } from "@/i18n";
import { Upload } from "lucide-react";
import { useFileDrop } from "./useFileDrop";

/**
 * 系统文件拖入时的全窗口遮罩。
 *
 * 只做视觉反馈：`pointer-events-none` 是必须的，否则遮罩会吃掉 drop 事件，
 * 浏览器端连提示都弹不出来；桌面端事件由 Rust 侧派发，同样不该被 DOM 拦截。
 */
export function FileDropLayer() {
  const { active, preview } = useFileDrop();

  if (!active) {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-background/85 p-6 backdrop-blur-sm">
      <div className="flex w-full max-w-sm flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-primary/70 bg-card px-6 py-7 text-center shadow-float ring-4 ring-primary/10">
        <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Upload className="size-6" aria-hidden />
        </span>
        <p className="mt-0.5 text-sm font-semibold">{translate("松开以添加到素材库")}</p>
        <p className="text-xs text-muted-foreground">
          {" "}{translate("单个文件复制进库，文件夹原位索引；重复素材自动跳过")}{" "}</p>
        {preview && (
          <p className="mt-1 max-w-full truncate rounded-md bg-muted px-2 py-1 font-mono text-[11px] text-foreground/80">
            {preview}
          </p>
        )}
      </div>
    </div>
  );
}
