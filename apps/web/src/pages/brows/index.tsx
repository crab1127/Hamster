/**
 * `/brows` —— 浏览器模块占位。
 * 剪藏能力目前在 Chrome 扩展；应用内 WebView 后续再接。
 */
export default function BrowsPage() {
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-sm text-muted-foreground">网页浏览与剪藏入口</p>
          <p className="mt-2 text-[11px] leading-5 text-muted-foreground/80">
            当前请使用浏览器扩展侧栏采集网页；应用内浏览器会在后续版本接入。
          </p>
        </div>
      </div>
    </main>
  );
}
