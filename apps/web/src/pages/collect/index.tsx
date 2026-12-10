import { ModuleHeader } from "@/components";
import { CollectView } from "./_/CollectView";

/** `/collect` —— 采集器。 */
export default function CollectPage() {
  return <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
  <ModuleHeader title="采集器" />
  <CollectView />
</div>;
}
