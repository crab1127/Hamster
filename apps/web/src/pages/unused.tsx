import { LIBRARY_ALL_PATH } from "@/features/library/paths";
import { RedirectKeepingSearch } from "@/features/library/RedirectKeepingSearch";

export default function UnusedRedirect() {
  return <RedirectKeepingSearch to={LIBRARY_ALL_PATH} />;
}
