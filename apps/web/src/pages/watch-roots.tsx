import { LIBRARY_FOLDERS_PATH } from "@/features/library/paths";
import { RedirectKeepingSearch } from "@/features/library/RedirectKeepingSearch";

export default function WatchRootsRedirect() {
  return <RedirectKeepingSearch to={LIBRARY_FOLDERS_PATH} />;
}
