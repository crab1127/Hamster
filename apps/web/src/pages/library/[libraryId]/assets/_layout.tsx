import { useEffect } from "react"
import { PanelRightClose, PanelRightOpen } from "lucide-react"
import { Button } from "@hdm/ui/components/button"
import { Progress } from "@hdm/ui/components/progress"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useDefaultLayout,
} from "@hdm/ui/components/resizable"
import { ModuleHeader } from "@/components/ModuleHeader"
import { Content } from "@/components/content"
import { useLiveEvents } from "@/live/useLiveEvents"
import { KeepAliveOutlet } from "@/router/keepAlive"
import type { PageMeta } from "@/router/pageRoute"
import type { ScanStatusResponse } from "@/api/types"
import { FileDropLayer } from "./_/FileDropLayer"
import { Inspector } from "./_/Inspector"
import { LibrarySidebar } from "./_/LibrarySidebar"
import { LibrarySwitcher } from "./_/LibrarySwitcher"
import { ScanProvider, useScanContext } from "./_/ScanProvider"
import { useAssetsUiStore } from "./_/selectionStore"
import { AssetsModuleSearch } from "./_/search/AssetsModuleSearch"

/** 模块级缓存：侧栏切走后再回来，保留侧栏/列表滚动与扫描态。 */
export const meta: PageMeta = {
  keepAlive: true,
}

/**
 * 进保留名单的叶子页：只认四个一级菜单。
 *
 * 文件夹下钻与画布是不同数据集、各有独立选中态，缓存它们只会白占内存，
 * 切回去还得重新对齐滚动位置，不如照常卸载。
 */
const KEEP_MENU = /^\/library\/[^/]+\/assets(\/(tags|trash|unclassified))?$/

/** 叶子层保留数：四个一级菜单 + 一个余量。 */
const KEEP_MENU_MAX = 5

/**
 * 扫描结束的结论文案。
 *
 * 准入是 default-allow（只有导入过滤规则说话），于是「0 个入库」有几种互不相同的
 * 原因：路径下没有文件、全被规则挡掉、全都不合规（无扩展名 / 超 4GB）、早就入过库。
 * 只报「处理 0 个文件」等于什么都没说 —— 用户没法判断该改规则还是改路径。
 */
function describeScanResult(status: ScanStatusResponse): {
  headline: string
  detail: string
} {
  const filtered = status.filtered > 0 ? `被规则过滤 ${status.filtered} 个` : ""
  const skipped = status.skipped > 0 ? `跳过 ${status.skipped} 个` : ""
  const others = [filtered, skipped].filter(Boolean).join("，")

  if (status.inserted > 0) {
    return { headline: `入库 ${status.inserted} 个素材`, detail: others }
  }
  if (status.filtered > 0) {
    return {
      headline: "没有可导入的文件",
      detail: `${filtered}。可在设置页「导入过滤规则」里放开`,
    }
  }
  if (status.skipped > 0) {
    return { headline: "没有可导入的文件", detail: skipped }
  }
  return { headline: "扫描完成，没有新素材", detail: "这些文件之前已经入库" }
}

/** 扫描进度浮层：扫描中常驻；结束且没入库东西时保留，等用户看到原因。 */
function ScanToast() {
  const { status, scanning, error, cancelScan, reset } = useScanContext()

  const emptyResult =
    !!status &&
    status.state === "done" &&
    status.inserted === 0 &&
    status.filtered + status.skipped > 0

  useEffect(() => {
    if (!status || scanning || status.state === "failed" || emptyResult) {
      return
    }
    const timer = setTimeout(reset, 4000)
    return () => clearTimeout(timer)
  }, [status, scanning, reset, emptyResult])

  if (!status && !error) {
    return null
  }

  const percent =
    status && status.total > 0
      ? Math.min(100, Math.round((status.scanned / status.total) * 100))
      : 0

  const doneSummary = status?.state === "done" ? describeScanResult(status) : null

  return (
    <div className="pointer-events-auto absolute right-5 bottom-5 z-40 w-64 rounded-xl border border-border bg-popover p-3.5 text-xs shadow-float">
      {scanning && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium">正在扫描</span>
            <button
              type="button"
              className="text-muted-foreground underline"
              onClick={() => void cancelScan()}
            >
              取消
            </button>
          </div>
          <Progress value={percent} />
          <p className="text-muted-foreground">
            {status?.scanned ?? 0}
            {status && status.total > 0 ? ` / ${status.total}` : ""} 个文件
          </p>
        </div>
      )}

      {!scanning && status?.state === "done" && doneSummary && (
        <div className="space-y-1">
          <div className="flex items-start justify-between gap-2">
            <span className="font-medium">{doneSummary.headline}</span>
            <button
              type="button"
              className="shrink-0 text-muted-foreground hover:text-foreground"
              onClick={reset}
            >
              关闭
            </button>
          </div>
          {doneSummary.detail && (
            <p className="text-muted-foreground leading-4">{doneSummary.detail}</p>
          )}
        </div>
      )}
      {!scanning && status?.state === "cancelled" && <span>扫描已取消</span>}
      {error && (
        <div className="flex items-start justify-between gap-2">
          <span className="text-destructive">{error}</span>
          <button
            type="button"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={reset}
          >
            关闭
          </button>
        </div>
      )}
    </div>
  )
}

/** 实时通道断了要显性提示：缩略图/监控刷新都会静默失效。 */
function LiveHint() {
  const status = useLiveEvents()
  if (status !== "error") {
    return null
  }
  return (
    <div className="pointer-events-none absolute top-3 right-5 z-40 rounded-full border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] text-destructive backdrop-blur">
      实时更新已断开，正在重连…
    </div>
  )
}

/** 顶栏右侧的 Inspector 开关：常驻，任何视图都能收起/展开右栏。 */
function InspectorToggle() {
  const inspectorOpen = useAssetsUiStore((state) => state.inspectorOpen)
  const toggleInspector = useAssetsUiStore((state) => state.toggleInspector)
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="ml-auto"
      aria-label={inspectorOpen ? "收起信息面板" : "展开信息面板"}
      aria-pressed={inspectorOpen}
      title={inspectorOpen ? "收起信息面板" : "展开信息面板"}
      onClick={toggleInspector}
    >
      {inspectorOpen ? (
        <PanelRightClose className="size-4" aria-hidden />
      ) : (
        <PanelRightOpen className="size-4" aria-hidden />
      )}
    </Button>
  )
}

/**
 * 素材模块布局：顶栏 + 可拖拽三栏壳（库侧栏 | 内容 Outlet | 信息面板 Inspector）+ 扫描/拖放。
 *
 * 信息面板与侧栏同属壳层，切换子路由不卸载 → 面板不消失、选中态保留。
 */
export default function AssetsLayout() {
  const inspectorOpen = useAssetsUiStore((state) => state.inspectorOpen)
  const panelIds = inspectorOpen
    ? ["assets-sidebar", "assets-main", "assets-inspector"]
    : ["assets-sidebar", "assets-main"]
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "hdm-assets-shell",
    panelIds,
    onlySaveAfterUserInteractions: true,
  })

  return (
    <ScanProvider>
      <ModuleHeader title={<LibrarySwitcher />} className="gap-2 pl-3">
        <div className="relative z-30 flex min-h-0 min-w-0 flex-1 items-center justify-center px-2">
          <AssetsModuleSearch />
        </div>
        <InspectorToggle />
      </ModuleHeader>
      <Content className="relative flex min-h-0 flex-1">
        {/* 不能给 Group 加随 panelIds 变化的 key：那样每次收/展 Inspector 都会整组卸载重建，
            侧栏、列表滚动、KeepAlive 页面全部重置。库本身支持条件渲染 Panel（面板注册/注销时
            重新挂载轴并保留内存布局），多套布局由 useDefaultLayout 的 panelIds 区分。 */}
        <ResizablePanelGroup
          orientation="horizontal"
          className="h-full min-h-0 w-full"
          defaultLayout={defaultLayout}
          onLayoutChanged={onLayoutChanged}
        >
          <ResizablePanel
            id="assets-sidebar"
            defaultSize={248}
            minSize={180}
            maxSize={400}
            groupResizeBehavior="preserve-pixel-size"
            className="min-h-0"
          >
            <LibrarySidebar />
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel id="assets-main" minSize={320} className="min-h-0">
            <div className="relative flex h-full min-h-0 min-w-0 flex-col">
              <KeepAliveOutlet max={KEEP_MENU_MAX} match={(key) => KEEP_MENU.test(key)} />
              <ScanToast />
              <LiveHint />
            </div>
          </ResizablePanel>
          {inspectorOpen && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel
                id="assets-inspector"
                defaultSize={360}
                minSize={280}
                groupResizeBehavior="preserve-pixel-size"
                className="min-h-0"
              >
                <Inspector />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
        <FileDropLayer />
      </Content>
    </ScanProvider>
  )
}
