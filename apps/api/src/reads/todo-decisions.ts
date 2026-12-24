import type { FleetAttentionLink, ModuleCode, StockOpenWorkItem, TODO_DECISION_CODES, TodoRow } from "@routiq/contracts";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { WORK_ORDER_COMPLETION_EVENTS } from "../commands/work-order-lookup.js";
import { assets, commands, workOrders } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { lastEvents } from "./actors.js";
import { serializeMinor } from "./serialize-minor.js";
import { stockDecisions } from "./stock-open-work.js";
import { clip, daysSince, type Today } from "./todo-facts.js";

type DecisionCode = (typeof TODO_DECISION_CODES)[number];
type RecordKind = Exclude<FleetAttentionLink, { id: null }>["kind"];
type ListKind = Extract<FleetAttentionLink, { id: null }>["kind"];

/** One record this caller may decide. */
interface Waiting {
  id: string;
  since: Date;
  branchId: string;
  asset?: { id: string; assetCode: string };
  money?: { currency: string; amountMinor: bigint };
  /** What names the record when it is the only one waiting. */
  facts: TodoRow["params"];
}

/**
 * One row per kind, or per currency where there is money to add up. A single
 * record is named and opened; several are counted and open their list.
 */
function rowsFor(
  code: DecisionCode,
  waiting: readonly Waiting[],
  links: { one: RecordKind | null; many: ListKind },
  today: Today,
): TodoRow[] {
  const groups = new Map<string, Waiting[]>();
  for (const item of waiting) {
    const key = item.money?.currency ?? "";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((group): TodoRow => {
    const oldest = group.reduce((first, item) => (item.since < first.since ? item : first));
    const only = group.length === 1 ? oldest : undefined;
    const money = oldest.money;
    return {
      code,
      severity: "WARNING",
      link:
        only !== undefined && links.one !== null
          ? { kind: links.one, id: only.id, number: null }
          : { kind: links.many, id: null, number: null },
      asset: only?.asset ?? null,
      branchId: only?.branchId ?? null,
      since: oldest.since.toISOString(),
      params: {
        count: group.length,
        days: daysSince(oldest.since, today),
        ...(only?.facts ?? {}),
        ...(money === undefined
          ? {}
          : {
              currency: money.currency,
              amountMinor: serializeMinor(group.reduce((sum, item) => sum + (item.money?.amountMinor ?? 0n), 0n)),
            }),
      },
    };
  });
}

/** Work orders held back by the approval limit, and finished repairs waiting for a yes: never the caller's own. */
async function workOrderDecisions(tx: TenantTx, auth: AuthContext, vehicles: SQL) {
  const rows = await tx
    .select({
      id: workOrders.id,
      status: workOrders.status,
      description: workOrders.description,
      expectedCostMinor: workOrders.expectedCostMinor,
      currency: workOrders.currency,
      createdAt: commands.executedAt,
      requesterId: commands.tenantActorPrincipalId,
      asset: { id: assets.id, assetCode: assets.assetCode },
      branchId: assets.branchId,
    })
    .from(workOrders)
    .innerJoin(assets, and(eq(assets.workspaceId, workOrders.workspaceId), eq(assets.id, workOrders.assetId)))
    .innerJoin(commands, and(eq(commands.workspaceId, workOrders.workspaceId), eq(commands.id, workOrders.createdByCommandId)))
    .where(and(vehicles, inArray(workOrders.status, ["SUBMITTED", "COMPLETION_SUBMITTED"])));

  const finished = rows.filter((row) => row.status === "COMPLETION_SUBMITTED");
  const completions = await lastEvents(
    tx,
    auth.workspaceId,
    "work_order",
    finished.map((row) => row.id),
    WORK_ORDER_COMPLETION_EVENTS,
  );
  const shared = (row: (typeof rows)[number]) => ({
    id: row.id,
    branchId: row.branchId,
    asset: row.asset,
    facts: { description: clip(row.description) },
  });

  return {
    toStart: rows
      .filter((row) => row.status === "SUBMITTED" && row.requesterId !== auth.principalId)
      .map((row): Waiting => ({
        ...shared(row),
        since: row.createdAt,
        money: { currency: row.currency, amountMinor: row.expectedCostMinor ?? 0n },
      })),
    finished: finished.flatMap((row): Waiting[] => {
      const completion = completions.get(row.id);
      if (completion?.actor.principalId === auth.principalId) return [];
      return [{ ...shared(row), since: completion?.occurredAt ?? row.createdAt }];
    }),
  };
}

function stockFacts(item: StockOpenWorkItem): Pick<Waiting, "money" | "facts"> {
  if (item.order !== null) {
    return {
      money: { currency: item.order.currency, amountMinor: BigInt(item.order.totalMinor) },
      facts: { supplierName: item.order.supplierName },
    };
  }
  if (item.transfer !== null) {
    return { facts: { fromBranch: item.transfer.source.name, toBranch: item.transfer.destination.name } };
  }
  return { facts: item.count === null ? {} : { itemName: item.count.item.name } };
}

/**
 * What waits for this caller's yes outside Money: work orders, finished
 * repairs, purchase orders, transfers and store counts. Only what the command
 * would accept from them, so nobody is sent to decide their own record.
 */
export async function decisionRows(
  tx: TenantTx,
  auth: AuthContext,
  modules: ReadonlySet<ModuleCode>,
  vehicles: SQL,
  today: Today,
): Promise<TodoRow[]> {
  const rows: TodoRow[] = [];
  if (modules.has("MAINTENANCE")) {
    const { toStart, finished } = await workOrderDecisions(tx, auth, vehicles);
    rows.push(
      ...rowsFor("WORK_ORDERS_TO_APPROVE", toStart, { one: "work_order", many: "work_orders_to_approve" }, today),
      ...rowsFor("REPAIRS_TO_APPROVE", finished, { one: "work_order", many: "work_orders_to_approve" }, today),
    );
  }
  if (modules.has("INVENTORY")) {
    const items = await stockDecisions(tx, auth, modules);
    const waiting = (kind: StockOpenWorkItem["kind"]) =>
      items
        .filter((item) => item.kind === kind)
        .map((item): Waiting => ({
          id: item.id,
          branchId: item.branch.id,
          since: new Date(item.waitingSince),
          ...stockFacts(item),
        }));
    rows.push(
      ...rowsFor("PURCHASE_ORDERS_TO_APPROVE", waiting("PURCHASE_ORDER"), { one: "purchase_order", many: "purchase_orders" }, today),
      ...rowsFor("TRANSFERS_TO_APPROVE", waiting("TRANSFER"), { one: "transfer_order", many: "transfer_orders" }, today),
      // A count has no page of its own: one or several, the list decides them.
      ...rowsFor("COUNTS_TO_APPROVE", waiting("COUNT"), { one: null, many: "stock_counts" }, today),
    );
  }
  return rows;
}
