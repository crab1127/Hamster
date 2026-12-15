import { cn } from "cn"

export const Content = ({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) => {
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-tl-sm bg-card",
        className
      )}
      style={{
        boxShadow:
          "0 0 10px 0 color-mix(in srgb, var(--sidebar-border) 100%, transparent)",
      }}
    >
      {children}
    </div>
  )
}
