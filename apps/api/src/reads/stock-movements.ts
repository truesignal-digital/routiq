import {
  stockMovementDetail,
  stockMovementListQuery,
  stockMovementListResponse,
  type ListSort,
} from "@routiq/contracts";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { financialEntries, inventoryItems, stockLocations, stockMovements } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { decodeKeysetCursor, encodeKeysetCursor } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { STOCK_READER_ROLES } from "./inventory-items.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { commandArtifacts } from "./record-artifacts.js";

/**
 * The stores a caller sees are those of the branches in their scope
 * (docs/specs/stock.md, Reads): a movement in another branch's store is not
 * listed, and its detail is 404 like one that does not exist.
 */
function inCallerBranches(auth: AuthContext): SQL {
  if (auth.branchScope === "ALL") return sql`true`;
  if (auth.branchScope.length === 0) return sql`false`;
  return inArray(stockLocations.branchId, [...auth.branchScope]);
}

/** The reversal of a receipt, joined to it so the receipt row says it was taken back. */
const reversals = alias(stockMovements, "reversals");

const movementColumns = {
  id: stockMovements.id,
  movementNumber: stockMovements.movementNumber,
  kind: stockMovements.kind,
  itemId: stockMovements.itemId,
  economicDate: stockMovements.economicDate,
  quantity: stockMovements.quantity,
  valueMinor: stockMovements.valueMinor,
  currency: stockMovements.currency,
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
  locationId: stockLocations.id,
  locationName: stockLocations.name,
  branchId: stockLocations.branchId,
};

function selectMovements(tx: TenantTx) {
  return tx
    .select(movementColumns)
    .from(stockMovements)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
    )
    .leftJoin(
      reversals,
      and(eq(reversals.workspaceId, stockMovements.workspaceId), eq(reversals.reversesMovementId, stockMovements.id)),
    );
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

function toListItem(row: MovementRow) {
  return {
    id: row.id,
    movementNumber: row.movementNumber,
    kind: row.kind,
    economicDate: row.economicDate,
    quantity: row.quantity,
    unitPriceMinor: unitPrice(row),
    valueMinor: Number(row.valueMinor),
    currency: row.currency,
    supplierName: row.supplierName,
    warrantyEndDate: row.warrantyEndDate,
    flags: row.flags,
    reversesMovementId: row.reversesMovementId,
    reversedByMovementId: row.reversedByMovementId,
    location: { id: row.locationId, name: row.locationName, branchId: row.branchId },
  };
}

/** Newest first: by date, then by number within a day (the later recorded first). */
const NEWEST_FIRST: ListSort<"date"> = { field: "date", direction: "desc" };
const cursorValue = z.string().regex(/^\d{4}-\d{2}-\d{2}#\d{1,10}$/);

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
      const { cursor, limit } = parsed.data;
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
          inCallerBranches(auth),
        ];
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
        return stockMovementListResponse.parse({ items: page.map(toListItem), nextCursor });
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
              inCallerBranches(auth),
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
          if (found !== undefined) entry = { ...found, amountMinor: Number(found.amountMinor) };
        }

        const files = await commandArtifacts(tx, auth.workspaceId, [row.createdByCommandId]);
        return stockMovementDetail.parse({
          ...toListItem(row),
          item,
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
    .where(and(eq(stockMovements.workspaceId, auth.workspaceId), eq(stockMovements.id, movementId), inCallerBranches(auth)))
    .limit(1);
  if (row === undefined) throw notFound();
  return row.createdByCommandId;
}
