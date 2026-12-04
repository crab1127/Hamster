import { LibraryShell } from "@/features/library/LibraryShell";

/**
 * 素材库的两栏布局：左侧导航 + 右侧内容。
 * 路由生成器会把 `library/` 下的页面（含 `collections/[id]`）挂到这个布局上。
 */
export default function LibraryLayout() {
  return <LibraryShell />;
}
