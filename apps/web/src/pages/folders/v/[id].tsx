import { LibraryView } from "@/features/library/LibraryView";

/** `/folders/v/:id` —— 虚拟文件夹成员浏览（不改磁盘路径）。 */
export default function VirtualFolderAssetsPage() {
  return <LibraryView scope="virtualFolder" />;
}
