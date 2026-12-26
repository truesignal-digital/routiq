import {
  seesStockValue,
  transferAvailability,
  transferAvailabilityQuery,
  transferOrderDetail,
  transferOrderListQuery,
  transferOrderListResponse,
  type HistoryActor,
  type ListSort,
  type Role,
  type TransferOrderListItem,
  type TransferOrderStatus,
} from "@routiq/contracts";
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import { availableToTransfer, heldForTransfers, transferProgress } from "../commands/transfer-orders.js";
import type { Db } from "../db/client.js";
import {
  branches,
  inventoryItems,
  principals,
  stockBuckets,
  stockLocations,
  stockMovements,
  transferConfirmationLines,
  transferConfirmations,
  transferDispatchLines,
  transferOrderLines,
  transferOrders,
  transferSettlements,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { decodeTimestampCursor, encodeKeysetCursor, microsecondKey } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { likePattern } from "./like-pattern.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { branchInScope } from "./stock-scope.js";

/** Whoever asks, decides, sends or counts, and Finance, which reads the value moving between branches. */
export const TRANSFER_ORDER_READER_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"];

const sourceBranches = alias(branches, "source_branches");
const destinationBranches = alias(branches, "destination_branches");
const sourceStores = alias(stockLocations, "source_stores");
const destinationStores = alias(stockLocations, "destination_stores");
const requesters = alias(principals, "requesters");
const deciders = alias(principals, "deciders");
const cancellers = alias(principals, "cancellers");
const dispatchers = alias(principals, "dispatchers");

/**
 * Both ends read a transfer: one gives the stock, the other waits for it. A
 * branch asked for is either end, of a transfer the caller already reads.
 */
export function transferInScope(auth: AuthContext, branchId?: string): SQL {
  const read = or(
    branchInScope(transferOrders.sourceBranchId, auth),
    branchInScope(transferOrders.destinationBranchId, auth),
  )!;
  if (branchId === undefined) return read;
  return and(read, or(eq(transferOrders.sourceBranchId, branchId), eq(transferOrders.destinationBranchId, branchId)))!;
}

/** "42", "BT-0042" and "TO-0042" name a transfer; anything else is the name of one of its branches. */
function matches(search: string): SQL {
  const number = /^(?:(?:BT|TO)-?)?0*(\d{1,9})$/i.exec(search)?.[1];
  const byBranch = or(
    ilike(sourceBranches.name, likePattern(search)),
    ilike(destinationBranches.name, likePattern(search)),
  )!;
  return number === undefined ? byBranch : or(eq(transferOrders.transferNumber, Number(number)), byBranch)!;
}

function holdsBranch(auth: AuthContext, branchId: string): boolean {
  return auth.branchScope === "ALL" || auth.branchScope.includes(branchId);
}

function actor(principalId: string, displayName: string | null): HistoryActor {
  return { principalId, displayName, scope: "WORKSPACE" };
}

/**
 * Units that left the source store and are neither at the destination nor
 * settled. Units settled as back at the source count once, as a settlement:
 * their TRANSFER_IN is into the source store.
 */
const inTransitSql = sql<number>`(
  select (
    coalesce((
      select -sum(m.quantity) from stock_movements m
      join transfer_order_lines l on l.workspace_id = m.workspace_id and l.id = m.transfer_order_line_id
      where l.workspace_id = ${transferOrders.workspaceId} and l.transfer_id = ${transferOrders.id}
        and (m.kind = 'TRANSFER_OUT' or m.location_id = ${transferOrders.destinationStoreId})
    ), 0)
    - coalesce((
      select sum(s.quantity) from transfer_settlements s
      where s.workspace_id = ${transferOrders.workspaceId} and s.transfer_id = ${transferOrders.id}
    ), 0)
  )::int
)`;

/** Null until the dispatch: 0 sent and not sent yet are different things. */
const dispatchedSql = sql<number | null>`(case when ${transferOrders.dispatchedAt} is not null then (
  select coalesce(-sum(m.quantity), 0)::int from stock_movements m
  join transfer_order_lines l on l.workspace_id = m.workspace_id and l.id = m.transfer_order_line_id
  where l.workspace_id = ${transferOrders.workspaceId} and l.transfer_id = ${transferOrders.id}
    and m.kind = 'TRANSFER_OUT'
) end)`;

/** The status the list filters on and the rows carry is this one expression. */
const statusSql = sql<TransferOrderStatus>`(case
  when ${transferOrders.cancelledAt} is not null then 'CANCELLED'
  when ${transferOrders.approved} is null then 'WAITING_APPROVAL'
  when not ${transferOrders.approved} then 'REJECTED'
  when ${transferOrders.dispatchedAt} is null then 'APPROVED'
  when ${inTransitSql} > 0 then 'IN_TRANSIT'
  else 'COMPLETE'
end)`;

/** Not finished: waiting for a decision, to be dispatched, or with units still between the stores. */
export const openTransferSql = sql`${statusSql} in ('WAITING_APPROVAL', 'APPROVED', 'IN_TRANSIT')`;

const transferStatusSql = (status: TransferOrderStatus) => sql`${statusSql} = ${status}`;

export function transferQuery(tx: TenantTx) {
  return tx
    .select({
      transfer: transferOrders,
      status: statusSql,
      inTransitUnits: inTransitSql,
      dispatchedUnits: dispatchedSql,
      cursorKey: microsecondKey(transferOrders.createdAt),
      sourceBranchCode: sourceBranches.code,
      sourceBranchName: sourceBranches.name,
      sourceStoreName: sourceStores.name,
      destinationBranchCode: destinationBranches.code,
      destinationBranchName: destinationBranches.name,
      destinationStoreName: destinationStores.name,
      requesterName: requesters.displayName,
      deciderName: deciders.displayName,
      cancellerName: cancellers.displayName,
      dispatcherName: dispatchers.displayName,
      lineCount: sql<number>`(
        select count(*)::int from transfer_order_lines l
        where l.workspace_id = ${transferOrders.workspaceId} and l.transfer_id = ${transferOrders.id}
      )`,
      requestedUnits: sql<number>`(
        select coalesce(sum(l.quantity), 0)::int from transfer_order_lines l
        where l.workspace_id = ${transferOrders.workspaceId} and l.transfer_id = ${transferOrders.id}
      )`,
    })
    .from(transferOrders)
    .innerJoin(
      sourceBranches,
      and(eq(sourceBranches.workspaceId, transferOrders.workspaceId), eq(sourceBranches.id, transferOrders.sourceBranchId)),
    )
    .innerJoin(
      destinationBranches,
      and(
        eq(destinationBranches.workspaceId, transferOrders.workspaceId),
        eq(destinationBranches.id, transferOrders.destinationBranchId),
      ),
    )
    .innerJoin(
      sourceStores,
      and(eq(sourceStores.workspaceId, transferOrders.workspaceId), eq(sourceStores.id, transferOrders.sourceStoreId)),
    )
    .innerJoin(
      destinationStores,
      and(
        eq(destinationStores.workspaceId, transferOrders.workspaceId),
        eq(destinationStores.id, transferOrders.destinationStoreId),
      ),
    )
    .leftJoin(requesters, eq(requesters.id, transferOrders.requesterPrincipalId))
    .leftJoin(deciders, eq(deciders.id, transferOrders.decidedByPrincipalId))
    .leftJoin(cancellers, eq(cancellers.id, transferOrders.cancelledByPrincipalId))
    .leftJoin(dispatchers, eq(dispatchers.id, transferOrders.dispatchedByPrincipalId))
    .$dynamic();
}

type TransferQueryRow = Awaited<ReturnType<typeof transferQuery>>[number];

function listItem(row: TransferQueryRow): TransferOrderListItem {
  const { transfer } = row;
  return {
    id: transfer.id,
    transferNumber: transfer.transferNumber,
    status: row.status,
    source: {
      branch: { id: transfer.sourceBranchId, code: row.sourceBranchCode, name: row.sourceBranchName },
      store: { id: transfer.sourceStoreId, name: row.sourceStoreName },
    },
    destination: {
      branch: { id: transfer.destinationBranchId, code: row.destinationBranchCode, name: row.destinationBranchName },
      store: { id: transfer.destinationStoreId, name: row.destinationStoreName },
    },
    requester: actor(transfer.requesterPrincipalId, row.requesterName),
    createdAt: transfer.createdAt.toISOString(),
    lineCount: row.lineCount,
    requestedUnits: row.requestedUnits,
    inTransitUnits: row.inTransitUnits,
    dispatchedUnits: row.dispatchedUnits,
    rowVersion: transfer.rowVersion,
  };
}

const NEWEST_FIRST: ListSort<"createdAt"> = { field: "createdAt", direction: "desc" };
const transferParams = z.object({ transferId: z.uuid() });

/** Whoever may ask for a transfer, so has to know what they can ask for. */
const TRANSFER_REQUESTER_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

/**
 * `GET /v1/transfer-orders` and `GET /v1/transfer-orders/:transferId`: the
 * transfers leaving or reaching the caller's branches. The destination reads
 * the units but not what the source store holds or what they are worth there.
 *
 * `GET /v1/transfer-orders/availability` answers for any branch: someone in
 * Yaoundé who asks Douala for tyres has to know that Douala has them. It gives
 * the number of one item only.
 */
export function registerTransferOrderReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/transfer-orders", module: "INVENTORY", roles: TRANSFER_ORDER_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = transferOrderListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, status, search, branchId } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeTimestampCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();

      return read(async (tx) => {
        const conditions: SQL[] = [eq(transferOrders.workspaceId, auth.workspaceId), transferInScope(auth, branchId)];
        if (status !== undefined) conditions.push(transferStatusSql(status));
        if (search !== undefined && search !== "") conditions.push(matches(search));
        if (decoded !== undefined) {
          conditions.push(
            sql`(${transferOrders.createdAt}, ${transferOrders.id}) < (${decoded.value}::timestamptz, ${decoded.id}::uuid)`,
          );
        }
        const rows = await transferQuery(tx)
          .where(and(...conditions))
          .orderBy(desc(transferOrders.createdAt), desc(transferOrders.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        const companyBranches = await tx
          .select({ id: branches.id, code: branches.code, name: branches.name })
          .from(branches)
          .where(and(eq(branches.workspaceId, auth.workspaceId), eq(branches.active, true)))
          .orderBy(asc(branches.name));
        return transferOrderListResponse.parse({
          companyBranches: companyBranches.map(({ id, code, name }) => ({ code, name, held: holdsBranch(auth, id) })),
          items: page.map(listItem),
          nextCursor:
            rows.length > limit && last !== undefined
              ? encodeKeysetCursor(NEWEST_FIRST, last.cursorKey, last.transfer.id)
              : null,
        });
      });
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/transfer-orders/availability",
      module: "INVENTORY",
      roles: TRANSFER_REQUESTER_ROLES,
      // Any branch on purpose: someone asking another branch for parts must know how many it can give. Quantity only.
      branchScope: "workspace",
    },
    async ({ req, auth, read }) => {
      const parsed = transferAvailabilityQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { sourceBranchCode, itemId } = parsed.data;

      return read(async (tx) => {
        const { workspaceId } = auth;
        const [found] = await tx
          .select({ storeId: stockLocations.id, onHand: stockBuckets.qtyOnHand })
          .from(branches)
          .innerJoin(
            inventoryItems,
            and(eq(inventoryItems.workspaceId, branches.workspaceId), eq(inventoryItems.id, itemId)),
          )
          .leftJoin(
            stockLocations,
            and(
              eq(stockLocations.workspaceId, branches.workspaceId),
              eq(stockLocations.branchId, branches.id),
              eq(stockLocations.isDefault, true),
            ),
          )
          .leftJoin(
            stockBuckets,
            and(
              eq(stockBuckets.workspaceId, branches.workspaceId),
              eq(stockBuckets.locationId, stockLocations.id),
              eq(stockBuckets.itemId, inventoryItems.id),
            ),
          )
          .where(
            and(eq(branches.workspaceId, workspaceId), eq(branches.code, sourceBranchCode), eq(branches.active, true)),
          )
          .limit(1);
        if (found === undefined) throw notFound();
        const { storeId, onHand } = found;
        const held = storeId === null ? 0 : ((await heldForTransfers(tx, workspaceId, storeId, [itemId])).get(itemId) ?? 0);
        return transferAvailability.parse({ available: availableToTransfer(Number(onHand ?? 0), held) });
      });
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/transfer-orders/:transferId",
      module: "INVENTORY",
      roles: TRANSFER_ORDER_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const params = transferParams.safeParse(req.params);
      if (!params.success) throw notFound();
      const { transferId } = params.data;

      return read(async (tx) => {
        const { workspaceId } = auth;
        const [row] = await transferQuery(tx)
          .where(and(eq(transferOrders.workspaceId, workspaceId), eq(transferOrders.id, transferId), transferInScope(auth)))
          .limit(1);
        if (row === undefined) throw notFound();
        const { transfer } = row;
        const holdsSource = holdsBranch(auth, transfer.sourceBranchId);
        const valueShown = holdsSource && seesStockValue(auth.role);

        const lineRows = await tx
          .select({
            line: transferOrderLines,
            carriedValueMinor: sql<string | null>`-${stockMovements.valueMinor}`,
            dispatchExcessQty: transferDispatchLines.excessQty,
            item: { id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit },
            onHand: stockBuckets.qtyOnHand,
          })
          .from(transferOrderLines)
          .innerJoin(
            inventoryItems,
            and(eq(inventoryItems.workspaceId, transferOrderLines.workspaceId), eq(inventoryItems.id, transferOrderLines.itemId)),
          )
          .leftJoin(
            transferDispatchLines,
            and(
              eq(transferDispatchLines.workspaceId, transferOrderLines.workspaceId),
              eq(transferDispatchLines.transferLineId, transferOrderLines.id),
            ),
          )
          .leftJoin(
            stockMovements,
            and(
              eq(stockMovements.workspaceId, transferDispatchLines.workspaceId),
              eq(stockMovements.id, transferDispatchLines.movementId),
            ),
          )
          .leftJoin(
            stockBuckets,
            and(
              eq(stockBuckets.workspaceId, transferOrderLines.workspaceId),
              eq(stockBuckets.itemId, transferOrderLines.itemId),
              eq(stockBuckets.locationId, transfer.sourceStoreId),
            ),
          )
          .where(and(eq(transferOrderLines.workspaceId, workspaceId), eq(transferOrderLines.transferId, transfer.id)))
          .orderBy(asc(transferOrderLines.lineNo));
        const held =
          holdsSource && (row.status === "WAITING_APPROVAL" || row.status === "APPROVED")
            ? await heldForTransfers(
                tx,
                workspaceId,
                transfer.sourceStoreId,
                lineRows.map(({ item }) => item.id),
                transfer,
              )
            : null;
        const progress = await transferProgress(tx, workspaceId, transfer.id);
        const lines = lineRows.map((found) => ({
          ...found,
          progress: progress.get(found.line.id) ?? { dispatched: 0, confirmed: 0, settled: 0, inTransit: 0 },
        }));

        const confirmations = await tx
          .select({ confirmation: transferConfirmations, name: principals.displayName })
          .from(transferConfirmations)
          .leftJoin(principals, eq(principals.id, transferConfirmations.confirmedByPrincipalId))
          .where(and(eq(transferConfirmations.workspaceId, workspaceId), eq(transferConfirmations.transferId, transfer.id)))
          .orderBy(desc(transferConfirmations.createdAt), desc(transferConfirmations.id));
        const counted =
          confirmations.length === 0
            ? []
            : await tx
                .select({
                  confirmationId: transferConfirmationLines.confirmationId,
                  lineId: transferConfirmationLines.transferLineId,
                  quantity: sql<number>`coalesce(${stockMovements.quantity}, 0)::int`,
                  excessQuantity: transferConfirmationLines.excessQty,
                })
                .from(transferConfirmationLines)
                .leftJoin(
                  stockMovements,
                  and(
                    eq(stockMovements.workspaceId, transferConfirmationLines.workspaceId),
                    eq(stockMovements.id, transferConfirmationLines.movementId),
                  ),
                )
                .where(
                  and(
                    eq(transferConfirmationLines.workspaceId, workspaceId),
                    inArray(
                      transferConfirmationLines.confirmationId,
                      confirmations.map(({ confirmation }) => confirmation.id),
                    ),
                  ),
                );
        const settlements = await tx
          .select({ settlement: transferSettlements, name: principals.displayName })
          .from(transferSettlements)
          .leftJoin(principals, eq(principals.id, transferSettlements.settledByPrincipalId))
          .where(and(eq(transferSettlements.workspaceId, workspaceId), eq(transferSettlements.transferId, transfer.id)))
          .orderBy(desc(transferSettlements.createdAt), desc(transferSettlements.id));

        const dispatched = transfer.dispatchedAt !== null;
        return transferOrderDetail.parse({
          ...listItem(row),
          lines: lines.map(({ line, item, onHand, carriedValueMinor, progress: units }) => ({
            lineKey: line.lineKey,
            lineNo: line.lineNo,
            item,
            requestedQuantity: line.quantity,
            dispatchedQuantity: dispatched ? units.dispatched : null,
            confirmedQuantity: units.confirmed,
            settledQuantity: units.settled,
            inTransitQuantity: units.inTransit,
            sourceOnHand: holdsSource ? Number(onHand ?? 0) : null,
            sourceAvailable: held === null ? null : availableToTransfer(Number(onHand ?? 0), held.get(item.id) ?? 0),
            carriedValueMinor: valueShown && dispatched ? Number(carriedValueMinor ?? 0) : null,
          })),
          decision:
            transfer.approved === null || transfer.decidedByPrincipalId === null || transfer.decidedAt === null
              ? null
              : {
                  approved: transfer.approved,
                  by: actor(transfer.decidedByPrincipalId, row.deciderName),
                  at: transfer.decidedAt.toISOString(),
                  note: transfer.decisionNote,
                },
          cancellation:
            transfer.cancelledAt === null || transfer.cancelledByPrincipalId === null || transfer.cancelReason === null
              ? null
              : {
                  by: actor(transfer.cancelledByPrincipalId, row.cancellerName),
                  at: transfer.cancelledAt.toISOString(),
                  reason: transfer.cancelReason,
                },
          dispatch:
            transfer.dispatchedAt === null || transfer.dispatchedByPrincipalId === null || transfer.dispatchDate === null
              ? null
              : {
                  by: actor(transfer.dispatchedByPrincipalId, row.dispatcherName),
                  at: transfer.dispatchedAt.toISOString(),
                  economicDate: transfer.dispatchDate,
                  lines: lines
                    .filter(({ dispatchExcessQty }) => dispatchExcessQty !== null)
                    .map(({ line, item, dispatchExcessQty, progress: units }) => ({
                      lineKey: line.lineKey,
                      item,
                      quantity: units.dispatched,
                      excessQuantity: dispatchExcessQty,
                    })),
                },
          confirmations: confirmations.map(({ confirmation, name }) => ({
            id: confirmation.id,
            by: actor(confirmation.confirmedByPrincipalId, name),
            at: confirmation.createdAt.toISOString(),
            economicDate: confirmation.economicDate,
            lines: lines.flatMap(({ line, item }) =>
              counted
                .filter((part) => part.confirmationId === confirmation.id && part.lineId === line.id)
                .map(({ quantity, excessQuantity }) => ({ lineKey: line.lineKey, item, quantity, excessQuantity })),
            ),
          })),
          settlements: settlements.map(({ settlement, name }) => {
            const settled = lines.find(({ line }) => line.id === settlement.transferLineId);
            return {
              id: settlement.id,
              by: actor(settlement.settledByPrincipalId, name),
              at: settlement.createdAt.toISOString(),
              economicDate: settlement.economicDate,
              lineKey: settled?.line.lineKey,
              item: settled?.item,
              outcome: settlement.outcome,
              quantity: settlement.quantity,
              reason: settlement.reason,
            };
          }),
        });
      });
    },
  );
}
