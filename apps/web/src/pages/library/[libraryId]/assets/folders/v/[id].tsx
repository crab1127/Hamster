import { LibraryView } from "../../_/LibraryView";

/** `/library/:id/assets/folders/v/:id` —— 虚拟文件夹成员浏览。 */
export default function AssetsVirtualFolderPage() {
  return <LibraryView scope="virtualFolder" />;
}
