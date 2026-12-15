import { translate } from "@/i18n";
import { createContext, useCallback, useContext, useEffect, type ReactNode } from "react";
import { onTrayAddAssets, pickAssets } from "@/lib/desktop";
import { useScan, type UseScanResult } from "./useScan";

const ScanContext = createContext<UseScanResult | null>(null);

/**
 * 扫描状态提到布局层：进度条、完成提示、抽屉/网格的刷新都是同一份状态。
 * 侧栏「添加监控目录」、拖拽入库、托盘「添加素材」都是触发方，不该各自持有一份轮询器。
 */
export function ScanProvider({ children }: { children: ReactNode }) {
  const scan = useScan();
  const { startScan } = scan;

  // 托盘"添加素材"等价于"添加文件夹"：存储策略走设置页的 `scan.default_mode`
  // （索引 / 复制），不传 mode 由 useScan 解析偏好。挂在布局层，不依赖顶栏按钮。
  const pickFoldersFromTray = useCallback(async () => {
    const paths = await pickAssets("folders");
    if (paths.length === 0) return;
    await startScan(paths);
  }, [startScan]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void onTrayAddAssets(() => {
      void pickFoldersFromTray();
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
  }, [pickFoldersFromTray]);

  return <ScanContext.Provider value={scan}>{children}</ScanContext.Provider>;
}

export function useScanContext(): UseScanResult {
  const value = useContext(ScanContext);
  if (!value) {
    throw new Error(translate("useScanContext 必须在 ScanProvider 内使用"));
  }
  return value;
}
