import { translate } from "@/i18n";
import { ModuleHeader } from "@/components";
import { CollectView } from "./_/CollectView";

/** `/collect` —— 全局采集器；下载落入选定/默认资源库（主库管队列）。 */
export default function CollectPage() {
  return (
    <>
      <ModuleHeader title={translate("采集器")} />
      <CollectView />
    </>
  );
}
