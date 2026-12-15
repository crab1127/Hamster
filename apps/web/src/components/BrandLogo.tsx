import { cn } from "cn"

/**
 * 应用标识（`apps/web/public/logo.svg`）。
 *
 * Logo 本身是透明底的黑色星标 + 橙色圆点，直接放在深色界面上星标会看不见，
 * 所以统一托在一层白色圆角底板上，再按外层尺寸缩放。
 */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        className
      )}
    >
      <img
        src="/logo.svg"
        alt=""
        draggable={false}
        className="size-[80%] select-none"
      />
    </span>
  )
}
