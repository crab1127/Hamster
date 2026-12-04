import { LibraryView } from "@/features/library/LibraryView";

/** `/library/collections/:id` —— 集合 id 由 LibraryView 从路由参数里取。 */
export default function LibraryCollectionPage() {
  return <LibraryView scope="collection" />;
}
