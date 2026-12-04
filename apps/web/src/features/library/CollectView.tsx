import { PlaceholderView } from "./PlaceholderView";

/** 素材采集占位：路由与侧栏先占住，下载引擎未接前不提供表单。 */
export function CollectView() {
  return (
    <PlaceholderView
      title="素材采集"
      description="即将支持粘贴链接采集素材入库。"
      hint="本页为占位，采集引擎接入前不会执行下载。"
    />
  );
}
