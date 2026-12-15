import { translate } from "@/i18n";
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
import type { NotificationDTO, NotificationKind } from "@/api/types";
import { describeError } from "@/lib/errors";
import { useNotificationActions, useNotifications } from "./useNotifications";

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

function NotificationRow({
  item,
  busy,
  onRead,
  onRemove,
}: {
  item: NotificationDTO;
  busy: boolean;
  onRead: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const Icon = KIND_ICON[item.kind] ?? Bell;

  return (
    <li
      className={
        "flex items-start gap-3 px-4 py-3 " +
        (item.read ? "opacity-70" : "bg-primary/[0.03]")
      }
    >
      <Icon
        className={
          "mt-0.5 size-4 shrink-0 " +
          (item.kind === "scan_warning" || item.kind === "scan_failed" || item.kind === "analysis_failed"
            ? "text-destructive"
            : "text-muted-foreground")
        }
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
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
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={translate("标为已读")}
            onClick={() => onRead(item.id)}
          >
            <CheckCheck className="size-3.5" aria-hidden />
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-label={translate("删除通知")}
          onClick={() => onRemove(item.id)}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </Button>
      </div>
    </li>
  );
}

export function NotificationsView() {
  const query = useNotifications();
  const { markRead, markAllRead, remove } = useNotificationActions();
  const items = query.data?.items ?? [];
  const unread = query.data?.unread ?? 0;
  const busy = markRead.isPending || markAllRead.isPending || remove.isPending;

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-4 px-5 py-2.5">
        <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">
          {query.isLoading && translate("连接服务端…")}
          {query.isError && <span className="text-destructive">{translate("读取通知失败")}</span>}
          {query.data &&
            (unread > 0 ? translate("{{p0}} 条未读 · 共 {{p1}} 条", { p0: unread, p1: items.length }) : translate("共 {{p0}} 条", { p0: items.length }))}
        </p>
        {unread > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => markAllRead.mutate()}
          >
            <CheckCheck className="size-3.5" aria-hidden />
            {" "}{translate("全部已读")}{" "}</Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {query.isError && (
          <p className="text-[11px] text-destructive">{describeError(query.error)}</p>
        )}

        {query.data && items.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-muted">
              <Bell className="size-6 text-muted-foreground" aria-hidden />
            </div>
            <div>
              <p className="text-sm font-medium">{translate("暂无通知")}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {" "}{translate("扫描或部分分析失败时会出现在这里。")}{" "}</p>
            </div>
          </div>
        )}

        {items.length > 0 && (
          <ul className="overflow-hidden rounded-xl border border-border bg-card shadow-card divide-y divide-border">
            {items.map((item) => (
              <NotificationRow
                key={item.id}
                item={item}
                busy={busy}
                onRead={(id) => markRead.mutate(id)}
                onRemove={(id) => remove.mutate(id)}
              />
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
