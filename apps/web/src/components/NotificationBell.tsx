import { translate } from "@/i18n";
import { Bell } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useNotificationBadge } from "@/pages/notifications/_/useNotifications";

/**
 * 顶栏通知入口：放在窗口控件左侧。
 * 未读角标来自 `/api/notifications`，靠 SSE `notification://created` 刷新。
 */
export function NotificationBell() {
  const unread = useNotificationBadge(true);
  const badge = unread > 0 ? (unread > 99 ? "99+" : String(unread)) : undefined;

  return (
    <NavLink
      to="/notifications"
      title={translate("通知")}
      aria-label={badge ? translate("通知，{{p0}} 条未读", { p0: badge }) : translate("通知")}
      className={({ isActive }) =>
        "relative flex h-9 w-9 items-center justify-center text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground " +
        (isActive ? "text-primary" : "")
      }
    >
      <Bell className="size-4" aria-hidden />
      {badge && (
        <span className="absolute right-1 top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-0.5 text-[9px] font-semibold tabular-nums text-destructive-foreground">
          {badge}
        </span>
      )}
    </NavLink>
  );
}
