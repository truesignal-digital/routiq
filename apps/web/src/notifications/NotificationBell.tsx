import type { NotificationEvent, NotificationItem } from "@routiq/contracts";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeftRight,
  Bell,
  ClipboardCheck,
  FileText,
  ReceiptText,
  ShoppingCart,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useOnline } from "@/lib/online";
import { cn } from "@/lib/utils";
import { useMeContext } from "../auth/me.js";
import type { CommandClient } from "../commands/instance.js";
import { useCommandLabel } from "../commands/labels.js";
import { formatRelativeTime } from "../lib/format.js";
import { NavCountBadge } from "../shell/NavCount.js";
import { notificationTarget, notificationWords } from "./notification-words.js";
import { useMarkRead, useNotifications, useUnreadCount } from "./useNotifications.js";

const ICONS: Record<NotificationEvent, LucideIcon> = {
  WORK_ORDER_WAITING: Wrench,
  WORK_ORDER_REFUSED: Wrench,
  REPAIR_WAITING: Wrench,
  REPAIR_REFUSED: Wrench,
  ENTRY_WAITING: ReceiptText,
  ENTRY_REFUSED: ReceiptText,
  PURCHASE_ORDER_WAITING: ShoppingCart,
  PURCHASE_ORDER_REFUSED: ShoppingCart,
  TRANSFER_WAITING: ArrowLeftRight,
  TRANSFER_REFUSED: ArrowLeftRight,
  COUNT_WAITING: ClipboardCheck,
  COUNT_REFUSED: ClipboardCheck,
  DOCUMENT_EXPIRING: FileText,
  DOCUMENT_LAST_DAY: FileText,
  RECEIPT_MISSING: ReceiptText,
};

/** The bell in every page's header (#756): what was refused, what waits for the viewer's approval, and what time brings. */
export function NotificationBell({ client }: { client?: CommandClient }) {
  const { t } = useTranslation();
  const unread = useUnreadCount();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="desktop-icon-sm"
            className="relative"
            aria-label={
              unread === undefined
                ? t("notifications.bellUnknown")
                : unread === 0
                  ? t("notifications.title")
                  : t("notifications.bellUnread", { count: unread })
            }
          />
        }
      >
        <Bell className="size-5 desktop:size-4" aria-hidden />
        {/* Out of the flow: a count that arrives never moves the header (#495). */}
        {unread !== undefined && unread > 0 && (
          <NavCountBadge
            value={unread}
            aria-hidden
            className="absolute top-0.5 right-0 h-4.5 min-w-4.5 rounded-full px-1 desktop:-top-1.5 desktop:-right-1.5"
          />
        )}
      </PopoverTrigger>
      {/* Focus starts on the panel, never on "Mark all as read": a second Enter would clear every mark. */}
      <PopoverContent
        ref={panel}
        initialFocus={panel}
        align="end"
        data-slot="notifications"
        className="w-[min(25rem,calc(100vw-1rem))] gap-0 p-0"
      >
        <NotificationPanel panel={panel} onLeave={() => setOpen(false)} {...(client === undefined ? {} : { client })} />
      </PopoverContent>
    </Popover>
  );
}

function NotificationPanel({
  panel,
  onLeave,
  client,
}: {
  panel: RefObject<HTMLDivElement | null>;
  onLeave: () => void;
  client?: CommandClient;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const { data, isError, isFetching, refetch } = useNotifications();
  const markRead = useMarkRead(client);
  const online = useOnline();
  const [failed, setFailed] = useState(false);
  const [marking, setMarking] = useState(false);
  const items = data?.items;
  const newest = items?.[0];

  return (
    <>
      <div className="flex min-h-12 items-center justify-between gap-2 border-b ps-3 pe-1">
        <PopoverTitle className="font-semibold">{t("notifications.title")}</PopoverTitle>
        {newest !== undefined && items?.some((item) => item.status === "UNREAD") && (
          <Button
            type="button"
            variant="ghost"
            size="desktop-sm"
            disabled={marking}
            onClick={async () => {
              setMarking(true);
              setFailed(false);
              // The button leaves with the last unread mark; focus must not leave with it.
              panel.current?.focus();
              setFailed(!(await markRead({ notificationId: newest.id, andOlder: true })));
              setMarking(false);
            }}
          >
            {label("mark-notifications-read", "submit")}
          </Button>
        )}
      </div>
      {failed && (
        <p role="alert" className="border-b px-3 py-2 text-destructive">
          {t("notifications.markFailed")}
        </p>
      )}
      {items !== undefined && (isError || !online) && (
        <p role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">
          {t("notifications.maybeOld")}
        </p>
      )}
      {items === undefined ? (
        !online ? (
          <p role="status" className="px-3 py-6 text-center text-muted-foreground">
            {t("shell.offline.waiting")}
          </p>
        ) : isError ? (
          <div className="flex flex-col items-start gap-3 p-3">
            <p role="alert">{t("notifications.loadFailed")}</p>
            <Button type="button" variant="outline" size="desktop-sm" disabled={isFetching} onClick={() => void refetch()}>
              {t("notifications.retry")}
            </Button>
          </div>
        ) : (
          <div role="status" className="flex flex-col gap-4 p-3">
            <span className="sr-only">{t("notifications.loading")}</span>
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex gap-3">
                <Skeleton className="size-4 shrink-0" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        )
      ) : items.length === 0 ? (
        <div className="px-3 py-6 text-center">
          <p className="font-medium">{t("notifications.empty")}</p>
          <p className="mt-1 text-muted-foreground">{t("notifications.emptyHint")}</p>
        </div>
      ) : (
        <ul className="max-h-[min(30rem,calc(100dvh-12rem))] overflow-y-auto overscroll-contain">
          {items.map((item) => (
            <NotificationRow
              key={item.id}
              item={item}
              onOpen={(leaves) => {
                if (item.status === "UNREAD") void markRead({ notificationId: item.id, andOlder: false });
                if (leaves) onLeave();
              }}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function NotificationRow({ item, onOpen }: { item: NotificationItem; onOpen: (leaves: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const locale = i18n.resolvedLanguage;
  const { title, detail, reason } = notificationWords(item, t, locale);
  const target = notificationTarget(item, me?.role);
  const Icon = ICONS[item.event];
  const unread = item.status === "UNREAD";
  const settled = item.status === "SETTLED";
  const waiting = item.event.endsWith("_WAITING");
  const refused = item.event.endsWith("_REFUSED");
  const time = formatRelativeTime(item.createdAt, locale);
  const by =
    item.actorName === null
      ? time
      : t("notifications.by", {
          step: waiting ? "waiting" : item.event === "REPAIR_REFUSED" ? "sentBack" : "refused",
          name: item.actorName,
          time,
        });

  const content = (
    <>
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          settled ? "text-muted-foreground" : refused ? "text-destructive" : "text-warning-foreground",
        )}
        aria-hidden
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn(unread ? "font-semibold" : "font-medium", settled && "text-muted-foreground")}>
          {title}
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">{detail}</span>
        {reason !== undefined && (
          <span className={cn("line-clamp-3 text-xs", settled && "text-muted-foreground")}>
            {t("notifications.reason", { reason })}
          </span>
        )}
        <span className="text-xs text-muted-foreground">
          {settled && `${t("notifications.settled")} · `}
          {by}
        </span>
      </span>
      {/* Kept in the row when read, so the words never re-wrap. */}
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread && "bg-primary")}>
        {unread && <span className="sr-only">{t("notifications.unread")}</span>}
      </span>
    </>
  );
  const row =
    "flex w-full items-start gap-3 px-3 py-3 text-start outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

  return (
    <li data-notification={item.event} data-status={item.status} className="border-b last:border-b-0">
      {target !== undefined ? (
        <Link
          to={target.to}
          {...(target.search === undefined ? {} : { search: target.search })}
          className={row}
          onClick={() => onOpen(true)}
        >
          {content}
        </Link>
      ) : unread ? (
        <button type="button" className={row} onClick={() => onOpen(false)}>
          {content}
        </button>
      ) : (
        <div className={cn(row, "hover:bg-transparent")}>{content}</div>
      )}
    </li>
  );
}
