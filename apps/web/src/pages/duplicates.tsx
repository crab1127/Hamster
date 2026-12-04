import { settingsDuplicatesPath } from "@/features/library/paths";
import { RedirectKeepingSearch } from "@/features/library/RedirectKeepingSearch";

export default function DuplicatesRedirect() {
  return <RedirectKeepingSearch to={settingsDuplicatesPath()} />;
}
