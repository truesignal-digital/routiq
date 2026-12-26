import {
  OPENING_STOCK_REASON,
  STOCK_MOVEMENT_GROUP_KINDS,
  seesStockValue,
  stockLedgerQuery,
  stockLedgerResponse,
  stockIssueListQuery,
  stockIssueListResponse,
  stockMovementDetail,
  stockMovementListQuery,
  stockMovementListResponse,
  type ListSort,
} from "@routiq/contracts";
import { and, eq, exists, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import {
  assets,
  financialEntries,
  inventoryItems,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  stockCounts,
  stockLocations,
  stockMovements,
  transferOrderLines,
  transferOrders,
  workOrders,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { commandActors } from "./actors.js";
import { decodeKeysetCursor, encodeKeysetCursor } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { STOCK_READER_ROLES } from "./inventory-items.js";
import { likePattern } from "./like-pattern.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { commandArtifacts } from "./record-artifacts.js";
import { countsOfMovements } from "./stock-counts.js";
import { storeInScope } from "./stock-scope.js";

/** The reversal of a receipt, joined to it so the receipt row says it was taken back. */
const reversals = alias(stockMovements, "reversals");

/**
 * An opening receipt, or the reversal of one (owner decision 2026-12-15): the
 * receipt carries `OPENING_STOCK` in reason_code; its reversal carries its own
 * cancellation reason, so it asks the receipt it names.
 */
const openingSql = sql<boolean>`(
  (${stockMovements.kind} = 'RECEIPT' and ${stockMovements.reasonCode} is not distinct from ${OPENING_STOCK_REASON})
  or (${stockMovements.kind} = 'RECEIPT_REVERSAL' and exists (
    select 1 from ${stockMovements} as o
    where o.workspace_id = ${stockMovements.workspaceId}
      and o.id = ${stockMovements.reversesMovementId}
      and o.reason_code = ${OPENING_STOCK_REASON}
  ))
)`;

/** On an issue: how many of its parts came back, the sum of its returns (#758). */
const returnedQuantitySql = sql<number | null>`case when ${stockMovements.kind} = 'ISSUE' then (
  select coalesce(sum(r.quantity), 0)::int from ${stockMovements} as r
  where r.workspace_id = ${stockMovements.workspaceId}
    and r.reverses_movement_id = ${stockMovements.id}
    and r.kind = 'RETURN'
) end`;

/** On goods that came with a delivery: the purchase order that counts them. */
const purchaseOrderSql = sql<{ id: string; orderNumber: number } | null>`(
  select json_build_object('id', ${purchaseOrders.id}, 'orderNumber', ${purchaseOrders.orderNumber})
  from ${purchaseReceiptLines}
  join ${purchaseReceipts}
    on ${purchaseReceipts.workspaceId} = ${purchaseReceiptLines.workspaceId}
    and ${purchaseReceipts.id} = ${purchaseReceiptLines.receiptId}
  join ${purchaseOrders}
    on ${purchaseOrders.workspaceId} = ${purchaseReceipts.workspaceId}
    and ${purchaseOrders.id} = ${purchaseReceipts.orderId}
  where ${purchaseReceiptLines.workspaceId} = ${stockMovements.workspaceId}
    and ${purchaseReceiptLines.id} = ${stockMovements.purchaseReceiptLineId}
)`;

/** On units that left for another store or came from one: the transfer that asked for it. */
const transferOrderSql = sql<{ id: string; transferNumber: number } | null>`(
  select json_build_object('id', ${transferOrders.id}, 'transferNumber', ${transferOrders.transferNumber})
  from ${transferOrderLines}
  join ${transferOrders}
    on ${transferOrders.workspaceId} = ${transferOrderLines.workspaceId}
    and ${transferOrders.id} = ${transferOrderLines.transferId}
  where ${transferOrderLines.workspaceId} = ${stockMovements.workspaceId}
    and ${transferOrderLines.id} = ${stockMovements.transferOrderLineId}
)`;

const movementColumns = {
  id: stockMovements.id,
  movementNumber: stockMovements.movementNumber,
  kind: stockMovements.kind,
  opening: openingSql,
  itemId: stockMovements.itemId,
  economicDate: stockMovements.economicDate,
  quantity: stockMovements.quantity,
  valueMinor: stockMovements.valueMinor,
  currency: stockMovements.currency,
  supplierId: stockMovements.partyId,
  supplierName: stockMovements.supplierName,
  warrantyStartDate: stockMovements.warrantyStartDate,
  warrantyEndDate: stockMovements.warrantyEndDate,
  warrantyKmLimit: stockMovements.warrantyKmLimit,
  flags: stockMovements.flags,
  reasonCode: stockMovements.reasonCode,
  reasonText: stockMovements.reasonText,
  reversesMovementId: stockMovements.reversesMovementId,
  financialEntryId: stockMovements.financialEntryId,
  createdByCommandId: stockMovements.createdByCommandId,
  createdAt: stockMovements.createdAt,
  reversedByMovementId: reversals.id,
  returnedQuantity: returnedQuantitySql,
  purchaseOrder: purchaseOrderSql,
  transferOrder: transferOrderSql,
  assetId: assets.id,
  assetCode: assets.assetCode,
  registrationNumber: assets.registrationNumber,
  workOrderId: workOrders.id,
  workOrderNumber: workOrders.number,
  locationId: stockLocations.id,
  locationName: stockLocations.name,
  branchId: stockLocations.branchId,
};

function selectMovements(tx: TenantTx) {
  return tx
    .select({ ...movementColumns, itemName: inventoryItems.name, itemUnit: inventoryItems.unit })
    .from(stockMovements)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
    )
    .innerJoin(
      inventoryItems,
      and(eq(inventoryItems.workspaceId, stockMovements.workspaceId), eq(inventoryItems.id, stockMovements.itemId)),
    )
    // Only a receipt's reversal: an issue's returns are many and are summed
    // in `returnedQuantity` instead (#758).
    .leftJoin(
      reversals,
      and(
        eq(reversals.workspaceId, stockMovements.workspaceId),
        eq(reversals.reversesMovementId, stockMovements.id),
        eq(reversals.kind, "RECEIPT_REVERSAL"),
      ),
    )
    .leftJoin(assets, and(eq(assets.workspaceId, stockMovements.workspaceId), eq(assets.id, stockMovements.assetId)))
    .leftJoin(
      workOrders,
      and(eq(workOrders.workspaceId, stockMovements.workspaceId), eq(workOrders.id, stockMovements.workOrderId)),
    );
}

/** "42" and "#42" name a movement; anything else is a part's name. */
function matches(search: string): SQL {
  const number = /^#?0*(\d{1,9})$/.exec(search)?.[1];
  const byName = ilike(inventoryItems.name, likePattern(search));
  return number === undefined ? byName : or(eq(stockMovements.movementNumber, Number(number)), byName)!;
}

type MovementRow = Awaited<ReturnType<ReturnType<typeof selectMovements>["where"]>>[number];

/**
 * A receipt's price per unit, and its reversal's: the value over the quantity,
 * exact because a receipt's value is quantity × unit price. Other kinds draw
 * at the store's average and have no unit price of their own.
 */
function unitPrice(row: MovementRow): number | null {
  if (row.kind !== "RECEIPT" && row.kind !== "RECEIPT_REVERSAL") return null;
  return Number(row.valueMinor / BigInt(row.quantity));
}

/**
 * One row as the caller may read it: unit price and value only for
 * Direction, the Administrateur and Finance (Proposed 2, #834). The
 * Technicien gets the same row with both null.
 */
function toListItem(row: MovementRow, showValue: boolean) {
  return {
    id: row.id,
    movementNumber: row.movementNumber,
    kind: row.kind,
    opening: row.opening,
    economicDate: row.economicDate,
    quantity: row.quantity,
    unitPriceMinor: showValue ? unitPrice(row) : null,
    valueMinor: showValue ? Number(row.valueMinor) : null,
    currency: row.currency,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    warrantyEndDate: row.warrantyEndDate,
    flags: row.flags,
    reversesMovementId: row.reversesMovementId,
    reversedByMovementId: row.reversedByMovementId,
    location: { id: row.locationId, name: row.locationName, branchId: row.branchId },
    asset:
      row.assetId === null || row.assetCode === null
        ? null
        : { id: row.assetId, assetCode: row.assetCode, registrationNumber: row.registrationNumber },
    workOrder:
      row.workOrderId === null || row.workOrderNumber === null ? null : { id: row.workOrderId, number: row.workOrderNumber },
    returnedQuantity: row.returnedQuantity,
    purchaseOrder: row.purchaseOrder,
    transferOrder: row.transferOrder,
  };
}

/** An adjustment row says which count it came from (#759). */
function countsOfAdjustments(tx: TenantTx, auth: AuthContext, rows: readonly MovementRow[]) {
  return countsOfMovements(
    tx,
    auth.workspaceId,
    rows.filter((row) => row.kind === "ADJUSTMENT").map((row) => row.id),
  );
}

const recorders = (tx: TenantTx, auth: AuthContext, rows: readonly Pick<MovementRow, "createdByCommandId">[]) =>
  commandActors(tx, auth.workspaceId, rows.map((row) => row.createdByCommandId));

/** Newest first: by date, then by number within a day (the later recorded first). */
const NEWEST_FIRST: ListSort<"date"> = { field: "date", direction: "desc" };
const INT4_MAX = 2_147_483_647;
/**
 * A movement cursor is `<economic date>#<movement number>`. Both halves are
 * bound as SQL casts (`::date`, `::integer`), so a forged cursor must be refused
 * here, not by Postgres: a real calendar date and a number that fits int4 (#840).
 */
const cursorValue = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}#\d{1,10}$/)
  .refine((value) => {
    const [date = "", number = ""] = value.split("#");
    // Year 0000 passes ISO 8601 but not Postgres `::date`.
    return z.iso.date().safeParse(date).success && !date.startsWith("0000-") && Number(number) <= INT4_MAX;
  });

const itemParams = z.object({ itemId: z.uuid() });
const movementParams = z.object({ movementId: z.uuid() });

/**
 * The movements reads of Stock slice 3 (#757): a part's history, and one
 * movement with its invoice, files and warranty.
 */
export function registerStockMovementReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  const deps = { db, requireAuth };

  defineRead(
    app,
    deps,
    {
      path: "/v1/inventory-items/:itemId/movements",
      module: "INVENTORY",
      roles: STOCK_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const params = itemParams.safeParse(req.params);
      if (!params.success) throw notFound();
      const parsed = stockMovementListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, group } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeKeysetCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && !cursorValue.safeParse(decoded?.value).success) throw invalidRequest();

      return read(async (tx) => {
        const [item] = await tx
          .select({ id: inventoryItems.id })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.workspaceId, auth.workspaceId), eq(inventoryItems.id, params.data.itemId)))
          .limit(1);
        if (item === undefined) throw notFound();

        const conditions: SQL[] = [
          eq(stockMovements.workspaceId, auth.workspaceId),
          eq(stockMovements.itemId, item.id),
          storeInScope(auth),
        ];
        if (group !== undefined) conditions.push(inArray(stockMovements.kind, [...STOCK_MOVEMENT_GROUP_KINDS[group]]));
        // A value correction can come from a receipt or a take-out: nobody counted then.
        if (group === "COUNTS") {
          conditions.push(
            exists(
              tx
                .select({ id: stockCounts.id })
                .from(stockCounts)
                .where(
                  and(eq(stockCounts.workspaceId, stockMovements.workspaceId), eq(stockCounts.adjustmentMovementId, stockMovements.id)),
                ),
            ),
          );
        }
        if (decoded !== undefined) {
          const [date, number] = String(decoded.value).split("#");
          conditions.push(
            sql`(${stockMovements.economicDate}, ${stockMovements.movementNumber}) < (${date}::date, ${Number(number)}::integer)`,
          );
        }
        const rows = await selectMovements(tx)
          .where(and(...conditions))
          .orderBy(sql`${stockMovements.economicDate} desc`, sql`${stockMovements.movementNumber} desc`)
          // One extra row is the has-next probe, never returned.
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        const nextCursor =
          rows.length > limit && last !== undefined
            ? encodeKeysetCursor(NEWEST_FIRST, `${last.economicDate}#${last.movementNumber}`, last.id)
            : null;
        const counts = await countsOfAdjustments(tx, auth, page);
        const people = await recorders(tx, auth, page);
        const showValue = seesStockValue(auth.role);
        return stockMovementListResponse.parse({
          items: page.map((row) => ({ ...toListItem(row, showValue), count: counts.get(row.id) ?? null, recordedBy: people.get(row.createdByCommandId) })),
          nextCursor,
        });
      });
    },
  );

  defineRead(
    app,
    deps,
    {
      path: "/v1/stock/movements",
      module: "INVENTORY",
      roles: STOCK_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const parsed = stockLedgerQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, kind, itemId, search, branchId } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeKeysetCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && !cursorValue.safeParse(decoded?.value).success) throw invalidRequest();
      // Proposed 2: the Technicien reads quantities, not what they are worth.
      const valueShown = seesStockValue(auth.role);

      return read(async (tx) => {
        const conditions: SQL[] = [eq(stockMovements.workspaceId, auth.workspaceId), storeInScope(auth, branchId)];
        if (kind !== undefined) conditions.push(eq(stockMovements.kind, kind));
        if (itemId !== undefined) conditions.push(eq(stockMovements.itemId, itemId));
        if (search !== undefined && search !== "") conditions.push(matches(search));
        if (decoded !== undefined) {
          const [date, number] = String(decoded.value).split("#");
          conditions.push(
            sql`(${stockMovements.economicDate}, ${stockMovements.movementNumber}) < (${date}::date, ${Number(number)}::integer)`,
          );
        }
        const rows = await selectMovements(tx)
          .where(and(...conditions))
          .orderBy(sql`${stockMovements.economicDate} desc`, sql`${stockMovements.movementNumber} desc`)
          // One extra row is the has-next probe, never returned.
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        const nextCursor =
          rows.length > limit && last !== undefined
            ? encodeKeysetCursor(NEWEST_FIRST, `${last.economicDate}#${last.movementNumber}`, last.id)
            : null;
        const counts = await countsOfAdjustments(tx, auth, page);
        const people = await recorders(tx, auth, page);
        return stockLedgerResponse.parse({
          valueShown,
          nextCursor,
          items: page.map((row) => ({
            ...toListItem(row, valueShown),
            count: counts.get(row.id) ?? null,
            recordedBy: people.get(row.createdByCommandId),
            item: { id: row.itemId, name: row.itemName, unit: row.itemUnit },
          })),
        });
      });
    },
  );

  defineRead(
    app,
    deps,
    {
      path: "/v1/stock/movements/:movementId",
      module: "INVENTORY",
      roles: STOCK_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const params = movementParams.safeParse(req.params);
      if (!params.success) throw notFound();
      return read(async (tx) => {
        const [row] = await selectMovements(tx)
          .where(
            and(
              eq(stockMovements.workspaceId, auth.workspaceId),
              eq(stockMovements.id, params.data.movementId),
              storeInScope(auth),
            ),
          )
          .limit(1);
        if (row === undefined) throw notFound();

        const [item] = await tx
          .select({ id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.workspaceId, auth.workspaceId), eq(inventoryItems.id, row.itemId)))
          .limit(1);
        if (item === undefined) throw notFound();

        let entry = null;
        if (row.financialEntryId !== null) {
          const reversalEntries = alias(financialEntries, "reversal_entries");
          const [found] = await tx
            .select({
              id: financialEntries.id,
              entryNumber: financialEntries.entryNumber,
              status: financialEntries.status,
              amountMinor: financialEntries.amountMinor,
              paymentMethod: financialEntries.paymentMethod,
              paymentReference: financialEntries.paymentReference,
              reversalEntryId: reversalEntries.id,
            })
            .from(financialEntries)
            .leftJoin(
              reversalEntries,
              and(
                eq(reversalEntries.workspaceId, financialEntries.workspaceId),
                eq(reversalEntries.reversesEntryId, financialEntries.id),
              ),
            )
            .where(and(eq(financialEntries.workspaceId, auth.workspaceId), eq(financialEntries.id, row.financialEntryId)))
            .limit(1);
          if (found !== undefined) {
            entry = { ...found, amountMinor: seesStockValue(auth.role) ? Number(found.amountMinor) : null };
          }
        }

        const files = await commandArtifacts(tx, auth.workspaceId, [row.createdByCommandId]);
        const people = await recorders(tx, auth, [row]);
        return stockMovementDetail.parse({
          ...toListItem(row, seesStockValue(auth.role)),
          item,
          recordedBy: people.get(row.createdByCommandId),
          warrantyStartDate: row.warrantyStartDate,
          warrantyKmLimit: row.warrantyKmLimit,
          reasonCode: row.reasonCode,
          reasonText: row.reasonText,
          entry,
          evidence: files.get(row.createdByCommandId) ?? [],
          createdAt: row.createdAt.toISOString(),
        });
      });
    },
  );
}

/**
 * `GET /v1/stock/issues?workOrderId=`: the parts issued to one work order,
 * newest first, each with what came back of it: the work order's "Pièces du
 * magasin" (#758). Only the stores of the caller's branches, as everywhere in
 * Stock. A work order holds a handful of issues, so the list is not paged.
 */
export function registerStockIssueReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/stock/issues", module: "INVENTORY", roles: STOCK_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = stockIssueListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      return read(async (tx) => {
        const rows = await tx
          .select({ ...movementColumns, itemName: inventoryItems.name, itemUnit: inventoryItems.unit })
          .from(stockMovements)
          .innerJoin(
            stockLocations,
            and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
          )
          .innerJoin(
            inventoryItems,
            and(eq(inventoryItems.workspaceId, stockMovements.workspaceId), eq(inventoryItems.id, stockMovements.itemId)),
          )
          .leftJoin(
            reversals,
            and(
              eq(reversals.workspaceId, stockMovements.workspaceId),
              eq(reversals.reversesMovementId, stockMovements.id),
              eq(reversals.kind, "RECEIPT_REVERSAL"),
            ),
          )
          .leftJoin(assets, and(eq(assets.workspaceId, stockMovements.workspaceId), eq(assets.id, stockMovements.assetId)))
          .leftJoin(
            workOrders,
            and(eq(workOrders.workspaceId, stockMovements.workspaceId), eq(workOrders.id, stockMovements.workOrderId)),
          )
          .where(
            and(
              eq(stockMovements.workspaceId, auth.workspaceId),
              eq(stockMovements.workOrderId, parsed.data.workOrderId),
              eq(stockMovements.kind, "ISSUE"),
              storeInScope(auth),
            ),
          )
          .orderBy(sql`${stockMovements.economicDate} desc`, sql`${stockMovements.movementNumber} desc`)
          .limit(200);
        const people = await recorders(tx, auth, rows);
        const showValue = seesStockValue(auth.role);
        return stockIssueListResponse.parse({
          items: rows.map((row) => ({
            ...toListItem(row, showValue),
            recordedBy: people.get(row.createdByCommandId),
            item: { id: row.itemId, name: row.itemName, unit: row.itemUnit },
          })),
        });
      });
    },
  );
}

/**
 * The movement a file download names, inside the caller's branches: the file
 * route (`artifacts/routes.ts`) checks the file is the movement command's own.
 */
export async function scopedMovementCommand(
  tx: TenantTx,
  auth: AuthContext,
  movementId: string,
): Promise<string> {
  const [row] = await tx
    .select({ createdByCommandId: stockMovements.createdByCommandId })
    .from(stockMovements)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
    )
    .where(and(eq(stockMovements.workspaceId, auth.workspaceId), eq(stockMovements.id, movementId), storeInScope(auth)))
    .limit(1);
  if (row === undefined) throw notFound();
  return row.createdByCommandId;
}
