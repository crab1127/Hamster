import { Navigate } from "react-router-dom";
import { settingsSectionPath, SETTINGS_DEFAULT_SLUG } from "./_paths";

/** `/settings` —— 跳到默认分组。 */
export default function SettingsIndex() {
  return <Navigate to={settingsSectionPath(SETTINGS_DEFAULT_SLUG)} replace />;
}
