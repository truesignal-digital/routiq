import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  MarkNotificationsReadPayload,
  NOTIFICATION_FACTS,
  NotificationCountResponse,
  NotificationItem,
  NotificationsResponse,
} from "@routiq/contracts";
import { sessionStore, useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";

/** A page left open learns of a refusal within a minute (#756), the answer's own time included; a hidden tab does not ask. */
const COUNT_EVERY_MS = 45_000;

const KNOWN_EVENTS: Record<keyof typeof NOTIFICATION_FACTS, true> = {
  WORK_ORDER_WAITING: true,
  WORK_ORDER_REFUSED: true,
  REPAIR_WAITING: true,
  REPAIR_REFUSED: true,
  ENTRY_WAITING: true,
  ENTRY_REFUSED: true,
  PURCHASE_ORDER_WAITING: true,
  PURCHASE_ORDER_REFUSED: true,
  TRANSFER_WAITING: true,
  TRANSFER_REFUSED: true,
  COUNT_WAITING: true,
  COUNT_REFUSED: true,
  DOCUMENT_EXPIRING: true,
  DOCUMENT_LAST_DAY: true,
  RECEIPT_MISSING: true,
};

const notificationsKey = (slug: string | undefined) => ["ws", slug, "notifications"] as const;
const countKey = (slug: string | undefined) => [...notificationsKey(slug), "count"] as const;
const listKey = (slug: string | undefined) => [...notificationsKey(slug), "list"] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCountResponse(value: unknown): value is NotificationCountResponse {
  return isObject(value) && Number.isInteger(value.unread) && (value.unread as number) >= 0;
}

function isNotification(value: unknown): value is NotificationItem {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.entityId === "string" &&
    typeof value.createdAt === "string" &&
    (value.status === "UNREAD" || value.status === "READ" || value.status === "SETTLED") &&
    (value.actorName === null || typeof value.actorName === "string") &&
    typeof value.event === "string" &&
    Object.hasOwn(KNOWN_EVENTS, value.event) &&
    isObject(value.facts)
  );
}

async function get(path: string, fetchImpl: typeof fetch): Promise<unknown> {
  const token = sessionStore.getToken();
  if (token === undefined) throw new Error("AUTH_REQUIRED");
  const response = await fetchImpl(path, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`NOTIFICATIONS_${response.status}`);
  return response.json();
}

export async function fetchNotificationCount(fetchImpl: typeof fetch = fetch): Promise<NotificationCountResponse> {
  const body = await get("/v1/notifications/count", fetchImpl);
  if (!isCountResponse(body)) throw new Error("NOTIFICATIONS_SHAPE");
  return body;
}

/** A kind this build does not know yet, sent by a newer server, is left out rather than failing the list. */
export async function fetchNotifications(fetchImpl: typeof fetch = fetch): Promise<NotificationsResponse> {
  const body = await get("/v1/notifications", fetchImpl);
  if (!isObject(body) || !Array.isArray(body.items)) throw new Error("NOTIFICATIONS_SHAPE");
  return { items: body.items.filter(isNotification) };
}

/** How many notices the viewer has not opened: the number on the bell. Undefined until the server has said. */
export function useUnreadCount(): number | undefined {
  const session = useActiveSession();
  // No session, no query: a signed-out shell keeps nothing in the cache.
  const [count] = useQueries({
    queries: (session === undefined ? [] : [session.workspaceSlug]).map((slug) => ({
      queryKey: countKey(slug),
      queryFn: () => fetchNotificationCount(),
      refetchInterval: COUNT_EVERY_MS,
    })),
  });
  return count?.data?.unread;
}

/** The viewer's latest notices, asked for each time the bell opens. */
export function useNotifications() {
  const session = useActiveSession();
  return useQuery({
    queryKey: listKey(session?.workspaceSlug),
    queryFn: () => fetchNotifications(),
    staleTime: 0,
  });
}

/** Marks notices as read, then asks the server again: the bell never shows a mark it did not take (ADR-0001). */
export function useMarkRead(client: CommandClient = commandClient) {
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;

  return async (payload: MarkNotificationsReadPayload): Promise<boolean> => {
    const result = await createCommandIntent<MarkNotificationsReadPayload>(
      client,
      "mark-notifications-read",
      1,
    ).submit(payload);
    await queryClient.invalidateQueries({ queryKey: notificationsKey(slug) });
    return result.ok;
  };
}
