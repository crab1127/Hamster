import { useCallback, useEffect, useState } from "react";
import { Button } from "@hdm/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog";
import { isDesktop, onTrayAddAssets, pickAssets } from "@/lib/desktop";
import type { ScanMode } from "@/api/types";
import { useScanContext } from "./ScanProvider";

/** 添加文件夹时的三种落库方式。文案要讲清“源文件会不会被动”。 */
const FOLDER_MODES: Array<{ value: ScanMode; title: string; description: string }> = [
  {
    value: "index",
    title: "只索引（不复制）",
    description: "原文件留在原处，库只记录路径。适合已在整理好的目录、或想边用边监控的文件夹。",
  },
  {
    value: "copy",
    title: "复制到库",
    description: "把文件复制一份进库，原文件保留。库可以整体搬走/同步，代价是磁盘占用翻倍。",
  },
  {
    value: "move",
    title: "移动到库",
    description: "复制进库后删除原文件。省空间，但原文件不再保留，请确认目录已不需要独立维护。",
  },
];

/**
 * “添加素材”入口：选路径 → 交给布局层的扫描状态机。
 * 进度条与完成提示由 `ScanToast` 统一渲染，这里只负责挑选与触发。
 *
 * 添加文件夹多一步选“索引 / 复制 / 移动”：这是物理多库能不能搬走的关键开关。
 */
export function AddAssetsButton() {
  const { scanning, startScan } = useScanContext();
  const [hint, setHint] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [mode, setMode] = useState<ScanMode>("index");
  const desktop = isDesktop();

  const pickAndScan = useCallback(
    async (kind: "files" | "folders", scanMode: ScanMode) => {
      setHint(null);
      const paths = await pickAssets(kind);
      if (paths.length === 0) {
        // 取消选择是正常操作，不打错误。
        return;
      }
      setHint(`已选择 ${paths.length} 项`);
      await startScan(paths, scanMode);
    },
    [startScan],
  );

  // 托盘“添加素材”等价于“添加文件夹（只索引）”。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void onTrayAddAssets(() => {
      void pickAndScan("folders", "index");
    }).then((off) => {
      if (disposed) {
        off();
      } else {
        unlisten = off;
      }
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [pickAndScan]);

  const confirmFolder = async () => {
    const chosen = mode;
    setFolderOpen(false);
    await pickAndScan("folders", chosen);
  };

  return (
    <div className="flex items-center gap-2">
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={!desktop || scanning}
          onClick={() => void pickAndScan("files", "index")}
        >
          添加文件
        </Button>
        <Button size="sm" disabled={!desktop || scanning} onClick={() => setFolderOpen(true)}>
          添加文件夹
        </Button>
      </div>

      {!desktop && (
        <p className="whitespace-nowrap text-xs text-muted-foreground">文件选择仅在桌面端可用</p>
      )}
      {scanning && hint && <p className="whitespace-nowrap text-xs text-muted-foreground">{hint}</p>}

      <Dialog open={folderOpen} onOpenChange={setFolderOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>添加文件夹</DialogTitle>
            <DialogDescription>先选择文件怎么进库，再挑选目录。</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            {FOLDER_MODES.map((item) => (
              <label
                key={item.value}
                className={
                  "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors " +
                  (mode === item.value
                    ? "border-primary/50 bg-primary/5"
                    : "border-border hover:bg-accent/40")
                }
              >
                <input
                  type="radio"
                  name="folder-scan-mode"
                  className="mt-1 accent-primary"
                  checked={mode === item.value}
                  onChange={() => setMode(item.value)}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-medium text-foreground">{item.title}</span>
                  <span className="text-[11px] leading-4 text-muted-foreground">
                    {item.description}
                  </span>
                </span>
              </label>
            ))}
          </div>

          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setFolderOpen(false)}>
              取消
            </Button>
            <Button size="sm" onClick={() => void confirmFolder()}>
              {mode === "index" ? "选择文件夹" : mode === "copy" ? "复制并添加" : "移动并添加"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
