import { createContext, useContext, type ReactNode } from "react";
import { useScan, type UseScanResult } from "./useScan";

const ScanContext = createContext<UseScanResult | null>(null);

/**
 * 扫描状态提到布局层：进度条、完成提示、抽屉/网格的刷新都是同一份状态。
 * 页面里的“添加文件/文件夹”只是触发方，不该各自持有一份轮询器。
 */
export function ScanProvider({ children }: { children: ReactNode }) {
  const scan = useScan();
  return <ScanContext.Provider value={scan}>{children}</ScanContext.Provider>;
}

export function useScanContext(): UseScanResult {
  const value = useContext(ScanContext);
  if (!value) {
    throw new Error("useScanContext 必须在 ScanProvider 内使用");
  }
  return value;
}
