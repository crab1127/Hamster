import { ModuleHeader } from "@/components";
import type { PageMeta } from "@/router/protectedRoute";
import { TaskCenterView } from "./_/TaskCenterView";
import { Content } from "@/components/content";

export const meta: PageMeta = {
  title: "任务中心",
  keepAlive: true,
};

export default function TaskPage() {
  return (
    <>
      <ModuleHeader title="任务中心" />
      <Content className="min-h-0 flex-1">
        <TaskCenterView />
      </Content>
    </>
  );
}
