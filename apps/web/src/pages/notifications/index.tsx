import { translate } from "@/i18n";
import { ModuleHeader } from "@/components";
import type { PageMeta } from "@/router/pageRoute";
import { Content } from "@/components/content";
import { NotificationsView } from "./_/NotificationsView";

export const meta: PageMeta = {
  title: translate("通知"),
  keepAlive: true,
};

/** `/notifications` —— 扫描 / 分析失败等应用内通知。 */
export default function NotificationsPage() {
  return (
    <>
      <ModuleHeader title={translate("通知")} />
      <Content className="min-h-0 flex-1">
        <NotificationsView />
      </Content>
    </>
  );
}
