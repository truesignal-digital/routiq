import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { STORED_STOCK_COUNT_REASONS, STOCK_COUNT_STATUSES } from "../commands/stock-count.js";
import { ROLES } from "../roles.js";
import { historyActor } from "./history.js";
import { listQuery, listResponse } from "./list.js";
import { stockMovementLocation } from "./stock-movements.js";

/**
 * One count (docs/specs/stock.md, #759). `systemQuantity` is what the store
 * held when the count was made; `differenceQuantity` is `counted − system`.
 * While the count waits, `onHandQuantity` is what the store holds now, and
 * `stale` says whether the store moved since the count. After the decision, `decidedBy` and
 * `decidedAt` say who and when; `adjustmentMovementId` is the movement an
 * approved count with a difference wrote.
 */
export const stockCountListItem = z.object({
  id: z.uuid(),
  status: z.enum(STOCK_COUNT_STATUSES),
  item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
  location: stockMovementLocation.extend({ branchCode: z.string() }),
  countedQuantity: z.number().int().nonnegative(),
  systemQuantity: z.number().int(),
  differenceQuantity: z.number().int(),
  onHandQuantity: z.number().int(),
  /**
   * Owner decision (#843, 2026-12-17): true when approval would be
   * refused with STOCK_COUNT_STALE, because the store's balance moved since
   * the count or the count kept no balance version to check against. Computed
   * by the server with the same test as the approval. Always false once the
   * count is decided.
   */
  stale: z.boolean(),
  reasonCode: z.enum(STORED_STOCK_COUNT_REASONS).nullable(),
  reasonText: z.string().nullable(),
  countedBy: historyActor,
  /** The counter's role when they counted: Direction decides only an Administrateur's count. */
  countedByRole: z.enum(ROLES),
  countedAt: z.iso.datetime({ offset: true }),
  decidedBy: historyActor.nullable(),
  decidedAt: z.iso.datetime({ offset: true }).nullable(),
  decisionNote: z.string().nullable(),
  rejectedReason: z.string().nullable(),
  adjustmentMovementId: z.uuid().nullable(),
  /** So a decision can send it as expectedVersion. */
  rowVersion: z.number().int().positive(),
});

/**
 * `GET /v1/stock/counts?status=`: the counts of the stores in the caller's
 * branches, newest first, keyset paged. `status=SUBMITTED` is "Counts
 * waiting"; `stale` parts those to approve (`false`) from those to count again
 * (`true`); `itemId` narrows to one part, `branchId` to one branch's store,
 * `countId` to one count, wherever it stands in the list.
 */
export const stockCountListQuery = listQuery(
  {
    status: z.enum(STOCK_COUNT_STATUSES).optional(),
    stale: z.enum(["true", "false"]).optional(),
    itemId: z.uuid().optional(),
    countId: z.uuid().optional(),
    branchId: z.uuid().optional(),
  },
  { defaultLimit: 50 },
);
export const stockCountListResponse = listResponse(stockCountListItem);

export type StockCountListItem = z.infer<typeof stockCountListItem>;
export type StockCountListQuery = z.input<typeof stockCountListQuery>;
export type StockCountListResponse = z.infer<typeof stockCountListResponse>;
