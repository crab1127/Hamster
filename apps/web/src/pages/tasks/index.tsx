import { translate } from "@/i18n";
import { ModuleHeader } from "@/components"
import type { PageMeta } from "@/router/pageRoute"
import { TaskCenterView } from "./_/TaskCenterView"
import { Content } from "@/components/content"
export const meta: PageMeta = {
  title: translate("任务中心"),
  keepAlive: true,
}

/** `/tasks` —— 全局任务中心（下载 / 模型 / 工具）。 */
export default function TaskPage() {
  return (
    <>
      <ModuleHeader title={translate("任务中心")} />
      <Content className="min-h-0 flex-1">
        <TaskCenterView />
      </Content>
    </>
  )
}
