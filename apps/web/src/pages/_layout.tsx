import { LibraryShell } from "@/features/library/LibraryShell";

/**
 * 素材库的两栏布局：左侧导航 + 右侧内容。
 * 根级 `_layout` 覆盖同层页面及 `collections/`、`folders/` 等子树。
 */
export default function LibraryLayout() {
  return <LibraryShell />;
}
