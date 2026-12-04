import { LibraryView } from "@/features/library/LibraryView";

/** `/folders/:id` —— 物理文件夹浏览；`?sub=` 为相对子路径。 */
export default function FolderAssetsPage() {
  return <LibraryView scope="folder" />;
}
