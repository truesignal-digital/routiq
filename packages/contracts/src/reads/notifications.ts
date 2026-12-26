import { z } from "zod";
import { moneyMinor } from "../envelope.js";

/** The bell shows the latest ones only; the records themselves stay in their own lists. */
export const NOTIFICATION_LIST_LIMIT = 50;

/**
 * UNREAD counts on the bell. READ was opened by its reader. SETTLED means the
 * record moved on (decided, cancelled, submitted again), so nothing is asked
 * of anyone any more, whether or not it was read.
 */
export const NOTIFICATION_STATUSES = ["UNREAD", "READ", "SETTLED"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

const workOrderFacts = z.object({
  assetId: z.uuid(),
  assetCode: z.string(),
  number: z.number().int().positive(),
  description: z.string(),
});
const entryFacts = z.object({
  number: z.string(),
  direction: z.enum(["REVENUE", "EXPENSE"]),
  amountMinor: moneyMinor,
  currency: z.string(),
  categoryLabelFr: z.string(),
  categoryLabelEn: z.string(),
  description: z.string().nullable(),
});
const purchaseOrderFacts = z.object({
  number: z.number().int().positive(),
  supplierName: z.string(),
  amountMinor: moneyMinor,
  currency: z.string(),
});
const transferFacts = z.object({
  number: z.number().int().positive(),
  fromBranch: z.string(),
  toBranch: z.string(),
});
const countFacts = z.object({ itemName: z.string(), branchName: z.string() });
const refused = { reason: z.string().nullable() };

/**
 * What each notice says, as the record stood when it was written: a later edit
 * of the record never rewrites a notice somebody already read. Stored rows are
 * read back through these shapes, so a fact added later must be optional.
 */
export const NOTIFICATION_FACTS = {
  WORK_ORDER_WAITING: workOrderFacts.extend({ amountMinor: moneyMinor.nullable(), currency: z.string() }),
  WORK_ORDER_REFUSED: workOrderFacts.extend(refused),
  REPAIR_WAITING: workOrderFacts,
  REPAIR_REFUSED: workOrderFacts.extend(refused),
  ENTRY_WAITING: entryFacts,
  ENTRY_REFUSED: entryFacts.extend({
    ...refused,
    /** The repair it pays for: where the workshop, which opens no entry, reads its costs. */
    repair: z.object({ id: z.uuid(), assetId: z.uuid() }).nullable(),
  }),
  PURCHASE_ORDER_WAITING: purchaseOrderFacts,
  PURCHASE_ORDER_REFUSED: purchaseOrderFacts.extend(refused),
  TRANSFER_WAITING: transferFacts,
  TRANSFER_REFUSED: transferFacts.extend(refused),
  COUNT_WAITING: countFacts,
  COUNT_REFUSED: countFacts.extend(refused),
} as const;

export type NotificationEvent = keyof typeof NOTIFICATION_FACTS;
export type NotificationFacts<E extends NotificationEvent> = z.infer<(typeof NOTIFICATION_FACTS)[E]>;

const common = {
  id: z.uuid(),
  /** The record the notice is about. */
  entityId: z.uuid(),
  status: z.enum(NOTIFICATION_STATUSES),
  createdAt: z.iso.datetime(),
  /** Who submitted or refused it; null when ROUTIQ wrote the notice itself. */
  actorName: z.string().nullable(),
};

function item<E extends NotificationEvent>(event: E) {
  return z.object({ ...common, event: z.literal(event), facts: NOTIFICATION_FACTS[event] });
}

export const notificationItem = z.discriminatedUnion("event", [
  item("WORK_ORDER_WAITING"),
  item("WORK_ORDER_REFUSED"),
  item("REPAIR_WAITING"),
  item("REPAIR_REFUSED"),
  item("ENTRY_WAITING"),
  item("ENTRY_REFUSED"),
  item("PURCHASE_ORDER_WAITING"),
  item("PURCHASE_ORDER_REFUSED"),
  item("TRANSFER_WAITING"),
  item("TRANSFER_REFUSED"),
  item("COUNT_WAITING"),
  item("COUNT_REFUSED"),
]);
export type NotificationItem = z.infer<typeof notificationItem>;

/** `GET /v1/notifications`: the caller's own notices, newest first. */
export const notificationsResponse = z.object({ items: z.array(notificationItem).max(NOTIFICATION_LIST_LIMIT) });
export type NotificationsResponse = z.infer<typeof notificationsResponse>;

/** `GET /v1/notifications/count`: how many are UNREAD, for the bell in every page's header. */
export const notificationCountResponse = z.object({ unread: z.number().int().nonnegative() });
export type NotificationCountResponse = z.infer<typeof notificationCountResponse>;
