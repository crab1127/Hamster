import { translate } from "@/i18n";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  FolderSearch,
  Sparkles,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import type { NotificationDTO, NotificationKind } from "@/api/types";
import { describeError } from "@/lib/errors";
import {
  useNotificationActions,
  useNotifications,
} from "@/pages/notifications/_/useNotifications";

const KIND_ICON: Record<NotificationKind, LucideIcon> = {
  scan_failed: FolderSearch,
  scan_warning: AlertTriangle,
  analysis_failed: Sparkles,
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * 设置页「通知」：查看、标已读、全部已读、清理。
 *
 * 通知由扫描与分析失败自动生成，后端暂无"按类型开关 / 保留期"这类偏好，
 * 所以这里如实只做收件箱管理；需要完整的通知面板可走页内链接。
 * 与顶栏铃铛共用 `["notifications"]` 查询和同一 client，操作后会同步。
 */
export function NotificationsSettings() {
  const query = useNotifications();
  const { markRead, markAllRead, remove } = useNotificationActions();
  const items = query.data?.items ?? [];
  const unread = query.data?.unread ?? 0;
  const busy = markRead.isPending || markAllRead.isPending || remove.isPending;

  const runRemove = (item: NotificationDTO) => {
    if (!window.confirm(translate("删除这条通知？\n「{{p0}}」", { p0: item.title }))) {
      return;
    }
    remove.mutate(item.id, {
      onError: (cause) =>
        toast.add({ title: translate("删除通知失败"), description: describeError(cause), type: "error" }),
    });
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-medium text-foreground">{translate("通知收件箱")}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {" "}{translate("扫描失败、部分分析失败会记录在这里。目前通知类型由服务端决定，暂不支持逐类关闭。")}{" "}</p>
          </div>
          <div className="flex items-center gap-2">
            {unread > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => markAllRead.mutate()}
              >
                <CheckCheck className="size-3.5" aria-hidden />
                {" "}{translate("全部已读（")}{unread}）
              </Button>
            )}
            <Link to="/notifications" className="text-[11px] text-primary hover:underline">
              {" "}{translate("打开完整通知页 →")}{" "}</Link>
          </div>
        </div>

        {query.isError && (
          <p className="text-[11px] text-destructive">{translate("读取通知失败：")}{describeError(query.error)}</p>
        )}
        {query.isPending && <p className="text-[11px] text-muted-foreground">{translate("正在读取通知…")}</p>}

        {query.data && items.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-border/70 bg-card py-10 text-center">
            <Bell className="size-6 text-muted-foreground" aria-hidden />
            <p className="text-xs font-medium">{translate("暂无通知")}</p>
            <p className="text-[11px] text-muted-foreground">{translate("扫描或分析失败时会出现在这里。")}</p>
          </div>
        )}

        {items.length > 0 && (
          <ul className="space-y-1.5">
            {items.map((item) => {
              const Icon = KIND_ICON[item.kind] ?? Bell;
              return (
                <li
                  key={item.id}
                  className={
                    "flex items-start gap-3 rounded-xl border border-border/70 bg-card px-3.5 py-2.5 " +
                    (item.read ? "opacity-70" : "bg-primary/[0.03]")
                  }
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-xs font-medium">{item.title}</p>
                      {!item.read && (
                        <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label={translate("未读")} />
                      )}
                      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                        {formatTime(item.created_at)}
                      </span>
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
                      {item.body}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {!item.read && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title={translate("标为已读")}
                        disabled={busy}
                        onClick={() => markRead.mutate(item.id)}
                      >
                        <CheckCheck className="size-3.5" aria-hidden />
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" title={translate("删除")} disabled={busy} onClick={() => runRemove(item)}>
                      <Trash2 className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export default NotificationsSettings;
