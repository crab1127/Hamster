import { LibraryView } from "../_/LibraryView";

/** `/library/:id/assets/folders/:id` —— 物理文件夹浏览；`?sub=` 为相对子路径。 */
export default function AssetsFolderPage() {
  return <LibraryView scope="folder" />;
}
