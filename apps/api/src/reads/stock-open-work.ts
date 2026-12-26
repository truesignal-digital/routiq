import {
  STOCK_OPEN_WORK_LIMIT,
  stockOpenWorkQuery,
  stockOpenWorkResponse,
  type HistoryActor,
  type ModuleCode,
  type Role,
  type StockOpenWorkItem,
  type StockOpenWorkKind,
} from "@routiq/contracts";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import { listCommandDefinitions } from "../commands/dispatcher.js";
import type { Db } from "../db/client.js";
import {
  branches,
  inventoryItems,
  principals,
  purchaseOrderRevisions,
  purchaseOrders,
  stockBuckets,
  stockCounts,
  stockLocations,
  transferConfirmations,
  transferOrderLines,
  transferOrders,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { defineRead } from "./define-read.js";
import { STOCK_READER_ROLES } from "./inventory-items.js";
import { stepsFor } from "./next-step.js";
import { listItem as orderListItem, openOrderSql, orderQuery, PURCHASE_ORDER_READER_ROLES } from "./purchase-orders.js";
import { invalidRequest } from "./read-gate.js";
import { isStockCountStale, STOCK_COUNT_READER_ROLES } from "./stock-counts.js";
import { lineInTransitSql } from "./stock-in-transit.js";
import { branchInScope, storeInScope } from "./stock-scope.js";
import {
  openTransferSql,
  transferInScope,
  transferQuery,
  TRANSFER_ORDER_READER_ROLES,
} from "./transfer-orders.js";

type Roles = StockOpenWorkItem["roles"];

/** Who may run a command, read from the command itself so this list cannot drift from it. */
function mayRun(command: string): Roles {
  const definition = listCommandDefinitions().find((candidate) => candidate.name === command);
  const [first, ...rest] = definition === undefined || definition.scope === "platform" ? [] : definition.allowedRoles;
  if (first === undefined) throw new Error(`No role may run ${command}, or it is not registered`);
  return [first, ...rest];
}

function actor(principalId: string, displayName: string | null): HistoryActor {
  return { principalId, displayName, scope: "WORKSPACE" };
}

function takes(auth: AuthContext, roles: readonly Role[], branchId: string): boolean {
  return roles.includes(auth.role) && (auth.branchScope === "ALL" || auth.branchScope.includes(branchId));
}

const NOTHING = { count: null, order: null, transfer: null } as const;

interface OpenWorkFilter {
  branchId?: string | undefined;
  /** Every open record, however many: a count over a cut list would be wrong. */
  all?: boolean;
}

async function openCounts(
  tx: TenantTx,
  auth: AuthContext,
  { branchId, all = false }: OpenWorkFilter,
): Promise<StockOpenWorkItem[]> {
  const query = tx
    .select({
      count: stockCounts,
      item: { id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit },
      branch: { id: branches.id, name: branches.name },
      balanceVersion: stockBuckets.rowVersion,
      counterName: principals.displayName,
    })
    .from(stockCounts)
    .innerJoin(
      inventoryItems,
      and(eq(inventoryItems.workspaceId, stockCounts.workspaceId), eq(inventoryItems.id, stockCounts.itemId)),
    )
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockCounts.workspaceId), eq(stockLocations.id, stockCounts.locationId)),
    )
    .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
    .leftJoin(
      stockBuckets,
      and(
        eq(stockBuckets.workspaceId, stockCounts.workspaceId),
        eq(stockBuckets.itemId, stockCounts.itemId),
        eq(stockBuckets.locationId, stockCounts.locationId),
      ),
    )
    .leftJoin(principals, eq(principals.id, stockCounts.countedByPrincipalId))
    .where(
      and(
        eq(stockCounts.workspaceId, auth.workspaceId),
        eq(stockCounts.status, "SUBMITTED"),
        storeInScope(auth, branchId),
      ),
    )
    .orderBy(asc(stockCounts.createdAt), asc(stockCounts.id));
  const rows = await (all ? query : query.limit(STOCK_OPEN_WORK_LIMIT + 1));
  return rows.map(({ count, item, branch, balanceVersion, counterName }) => {
    // Proposed 3: Direction decides only an Administrateur's count.
    const deciders = mayRun("approve-stock-count");
    const roles: Roles = count.countedByRole === "ADMIN" ? deciders : ["ADMIN"];
    return {
      ...NOTHING,
      kind: "COUNT",
      id: count.id,
      number: null,
      step: isStockCountStale(count.bucketRowVersion, balanceVersion) ? "RECOUNT" : "DECIDE_COUNT",
      waitingSince: count.createdAt.toISOString(),
      branch,
      roles,
      canAct: takes(auth, roles, branch.id) && count.countedByPrincipalId !== auth.principalId,
      handedOverBy: actor(count.countedByPrincipalId, counterName),
      count: { item, countedQuantity: count.countedQuantity, systemQuantity: count.systemQuantity },
    };
  });
}

async function openOrders(
  tx: TenantTx,
  auth: AuthContext,
  { branchId, all = false }: OpenWorkFilter,
): Promise<StockOpenWorkItem[]> {
  const query = orderQuery(tx)
    .where(
      and(
        eq(purchaseOrders.workspaceId, auth.workspaceId),
        branchInScope(purchaseOrders.branchId, auth, branchId),
        openOrderSql,
      ),
    )
    .orderBy(asc(sql`coalesce(${purchaseOrderRevisions.decidedAt}, ${purchaseOrderRevisions.createdAt})`), asc(purchaseOrders.id));
  const rows = (await (all ? query : query.limit(STOCK_OPEN_WORK_LIMIT + 1))).map((row) => ({
    row,
    view: orderListItem(row),
  }));
  const own = rows.filter(
    ({ row, view }) => view.status === "WAITING_APPROVAL" && row.revision.submittedByPrincipalId === auth.principalId,
  );
  const ownSteps = await stepsFor(
    tx,
    auth,
    "DECIDE_PURCHASE_ORDER",
    own.map(({ view }) => ({
      branchId: view.branch.id,
      amountMinor: BigInt(view.totalMinor),
      makerIds: [auth.principalId],
    })),
  );
  const colleagueDecides = new Set(own.filter((_, index) => (ownSteps[index]?.people.length ?? 0) > 0).map(({ view }) => view.id));
  return rows.map(({ row, view }): StockOpenWorkItem => {
    const { revision } = row;
    const shared = {
      ...NOTHING,
      kind: "PURCHASE_ORDER" as const,
      id: view.id,
      number: view.orderNumber,
      branch: { id: view.branch.id, name: view.branch.name },
      order: {
        supplierName: view.supplier.name,
        totalMinor: view.totalMinor,
        currency: view.currency,
        orderedUnits: row.orderedUnits,
        receivedUnits: row.acceptedUnits,
      },
    };
    if (view.status === "WAITING_APPROVAL") {
      const roles = mayRun("approve-purchase-order");
      const isOwn = revision.submittedByPrincipalId === auth.principalId;
      return {
        ...shared,
        step: "DECIDE_ORDER",
        waitingSince: view.submittedAt,
        roles,
        // Direction may approve their own, on the record (self-approve-purchase-order),
        // but it waits for them only when no colleague can decide it.
        canAct: isOwn
          ? takes(auth, mayRun("self-approve-purchase-order"), view.branch.id) && !colleagueDecides.has(view.id)
          : takes(auth, roles, view.branch.id),
        handedOverBy: view.submittedBy,
      };
    }
    if (revision.decidedAt === null || revision.decidedByPrincipalId === null) {
      throw new Error(`Purchase order ${view.id} is decided without a decision`);
    }
    const roles = mayRun(view.status === "REJECTED" ? "submit-purchase-order" : "receive-purchase-order");
    return {
      ...shared,
      step: view.status === "REJECTED" ? "CORRECT_ORDER" : "RECEIVE_ORDER",
      waitingSince: revision.decidedAt.toISOString(),
      roles,
      canAct: takes(auth, roles, view.branch.id),
      handedOverBy: actor(revision.decidedByPrincipalId, row.deciderName),
    };
  });
}

async function openTransfers(
  tx: TenantTx,
  auth: AuthContext,
  { branchId, all = false }: OpenWorkFilter,
): Promise<StockOpenWorkItem[]> {
  const query = transferQuery(tx)
    .where(
      and(
        eq(transferOrders.workspaceId, auth.workspaceId),
        transferInScope(auth, branchId),
        openTransferSql,
      ),
    )
    .orderBy(
      asc(sql`coalesce(${transferOrders.dispatchedAt}, ${transferOrders.decidedAt}, ${transferOrders.createdAt})`),
      asc(transferOrders.id),
    );
  const rows = await (all ? query : query.limit(STOCK_OPEN_WORK_LIMIT + 1));
  const arrivals =
    rows.length === 0
      ? []
      : await tx
          .select({
            transferId: transferConfirmations.transferId,
            confirmedAt: transferConfirmations.createdAt,
            confirmedBy: transferConfirmations.confirmedByPrincipalId,
            confirmerName: principals.displayName,
          })
          .from(transferConfirmations)
          .leftJoin(principals, eq(principals.id, transferConfirmations.confirmedByPrincipalId))
          .where(
            and(
              eq(transferConfirmations.workspaceId, auth.workspaceId),
              inArray(
                transferConfirmations.transferId,
                rows.map((row) => row.transfer.id),
              ),
            ),
          )
          .orderBy(asc(transferConfirmations.createdAt));

  const lines =
    rows.length === 0
      ? []
      : await tx
          .select({
            transferId: transferOrderLines.transferId,
            itemId: transferOrderLines.itemId,
            name: inventoryItems.name,
            unit: inventoryItems.unit,
            requested: sql<number>`sum(${transferOrderLines.quantity})::int`,
            inTransit: sql<number>`sum(${lineInTransitSql})::int`,
          })
          .from(transferOrderLines)
          .innerJoin(
            transferOrders,
            and(
              eq(transferOrders.workspaceId, transferOrderLines.workspaceId),
              eq(transferOrders.id, transferOrderLines.transferId),
            ),
          )
          .innerJoin(
            inventoryItems,
            and(
              eq(inventoryItems.workspaceId, transferOrderLines.workspaceId),
              eq(inventoryItems.id, transferOrderLines.itemId),
            ),
          )
          .where(
            and(
              eq(transferOrderLines.workspaceId, auth.workspaceId),
              inArray(
                transferOrderLines.transferId,
                rows.map((row) => row.transfer.id),
              ),
            ),
          )
          .groupBy(transferOrderLines.transferId, transferOrderLines.itemId, inventoryItems.name, inventoryItems.unit);

  return rows.map((row): StockOpenWorkItem => {
    const { transfer } = row;
    const concerned = lines
      .filter((line) => line.transferId === transfer.id)
      .map(({ name, unit, requested, inTransit }) => ({
        name,
        unit,
        quantity: transfer.dispatchedAt === null ? requested : inTransit,
      }))
      .filter(({ quantity }) => quantity > 0);
    const [first] = concerned;
    const source = { id: transfer.sourceBranchId, name: row.sourceBranchName };
    const destination = { id: transfer.destinationBranchId, name: row.destinationBranchName };
    const shared = {
      ...NOTHING,
      kind: "TRANSFER" as const,
      id: transfer.id,
      number: transfer.transferNumber,
      transfer: {
        source,
        destination,
        requestedUnits: row.requestedUnits,
        inTransitUnits: row.inTransitUnits,
        itemCount: concerned.length,
        onlyItem: concerned.length === 1 && first !== undefined ? first : null,
      },
    };
    if (transfer.decidedAt === null || transfer.decidedByPrincipalId === null) {
      const roles = mayRun("approve-transfer-order");
      return {
        ...shared,
        step: "DECIDE_TRANSFER",
        waitingSince: transfer.createdAt.toISOString(),
        branch: source,
        roles,
        canAct: takes(auth, roles, source.id) && transfer.requesterPrincipalId !== auth.principalId,
        handedOverBy: actor(transfer.requesterPrincipalId, row.requesterName),
      };
    }
    if (transfer.dispatchedAt === null || transfer.dispatchedByPrincipalId === null) {
      const roles = mayRun("dispatch-transfer");
      return {
        ...shared,
        step: "DISPATCH_TRANSFER",
        waitingSince: transfer.decidedAt.toISOString(),
        branch: source,
        roles,
        canAct: takes(auth, roles, source.id),
        handedOverBy: actor(transfer.decidedByPrincipalId, row.deciderName),
      };
    }
    const dispatchedIt = transfer.dispatchedByPrincipalId === auth.principalId;
    const counted = arrivals.filter((arrival) => arrival.transferId === transfer.id);
    const last = counted.at(-1);
    if (last === undefined) {
      const roles = mayRun("confirm-transfer-arrival");
      return {
        ...shared,
        step: "CONFIRM_ARRIVAL",
        waitingSince: transfer.dispatchedAt.toISOString(),
        branch: destination,
        roles,
        canAct: takes(auth, roles, destination.id) && !dispatchedIt,
        handedOverBy: actor(transfer.dispatchedByPrincipalId, row.dispatcherName),
      };
    }
    const roles = mayRun("settle-transfer-discrepancy");
    const countedIt = counted.some((arrival) => arrival.confirmedBy === auth.principalId);
    return {
      ...shared,
      step: "SETTLE_MISSING",
      waitingSince: last.confirmedAt.toISOString(),
      branch: source,
      roles,
      canAct: takes(auth, roles, source.id) && !dispatchedIt && !countedIt,
      handedOverBy: actor(last.confirmedBy, last.confirmerName),
    };
  });
}

/** The counts, purchase orders and transfers this caller may act on now, for the To do. */
export async function stockToDo(
  tx: TenantTx,
  auth: AuthContext,
  modules: ReadonlySet<ModuleCode>,
): Promise<StockOpenWorkItem[]> {
  const filter = { all: true };
  const items = [
    ...(await openCounts(tx, auth, filter)),
    ...(modules.has("PURCHASING") ? await openOrders(tx, auth, filter) : []),
    ...(await openTransfers(tx, auth, filter)),
  ];
  return items.filter((item) => item.canAct);
}

/**
 * `GET /v1/stock/open-work`: every count, purchase order and transfer that
 * waits for someone, with the step, whose it is and whether it is the
 * caller's. A kind the caller does not read, or whose module is off, is left
 * out of `kinds` rather than answered as nothing waiting.
 */
export function registerStockOpenWorkReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/stock/open-work", module: "INVENTORY", roles: STOCK_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, modules, read }) => {
      const parsed = stockOpenWorkQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { branchId } = parsed.data;

      return read(async (tx) => {
        const kinds: StockOpenWorkKind[] = [];
        const items: StockOpenWorkItem[] = [];
        let complete = true;
        const list = async (
          kind: StockOpenWorkKind,
          load: (tx: TenantTx, auth: AuthContext, filter: OpenWorkFilter) => Promise<StockOpenWorkItem[]>,
        ) => {
          kinds.push(kind);
          const found = await load(tx, auth, { branchId });
          if (found.length > STOCK_OPEN_WORK_LIMIT) complete = false;
          items.push(...found.slice(0, STOCK_OPEN_WORK_LIMIT));
        };
        if (STOCK_COUNT_READER_ROLES.includes(auth.role)) await list("COUNT", openCounts);
        if (modules.has("PURCHASING") && PURCHASE_ORDER_READER_ROLES.includes(auth.role)) {
          await list("PURCHASE_ORDER", openOrders);
        }
        if (TRANSFER_ORDER_READER_ROLES.includes(auth.role)) await list("TRANSFER", openTransfers);

        items.sort(
          (a, b) => Number(b.canAct) - Number(a.canAct) || a.waitingSince.localeCompare(b.waitingSince),
        );
        return stockOpenWorkResponse.parse({ asOf: new Date().toISOString(), kinds, complete, items });
      });
    },
  );
}
