import { LibraryView } from "./_/LibraryView";

/** `/library/:id/assets/unclassified` —— 未分类素材（无标签、无虚拟文件夹、不在真实文件夹下）。 */
export default function AssetsUnclassifiedPage() {
  return <LibraryView scope="unclassified" />;
}
