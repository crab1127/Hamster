import { useCallback, useEffect, useState } from "react";
import { Button } from "@hdm/ui/components/button";
import { isDesktop, onTrayAddAssets, pickAssets, type AssetPickMode } from "@/lib/desktop";
import { useScanContext } from "./ScanProvider";

/**
 * “添加素材”入口：选路径 → 交给布局层的扫描状态机。
 * 进度条与完成提示由 `ScanToast` 统一渲染，这里只负责挑选与触发。
 */
export function AddAssetsButton() {
  const { scanning, startScan } = useScanContext();
  const [hint, setHint] = useState<string | null>(null);
  const desktop = isDesktop();

  const pickAndScan = useCallback(
    async (mode: AssetPickMode) => {
      setHint(null);
      const paths = await pickAssets(mode);
      if (paths.length === 0) {
        // 取消选择是正常操作，不打错误。
        return;
      }
      setHint(`已选择 ${paths.length} 项`);
      await startScan(paths);
    },
    [startScan],
  );

  // 托盘“添加素材”等价于“添加文件夹”。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void onTrayAddAssets(() => {
      void pickAndScan("folders");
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

  return (
    <div className="flex items-center gap-2">
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={!desktop || scanning}
          onClick={() => void pickAndScan("files")}
        >
          添加文件
        </Button>
        <Button size="sm" disabled={!desktop || scanning} onClick={() => void pickAndScan("folders")}>
          添加文件夹
        </Button>
      </div>

      {!desktop && (
        <p className="whitespace-nowrap text-xs text-muted-foreground">文件选择仅在桌面端可用</p>
      )}
      {scanning && hint && <p className="whitespace-nowrap text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
