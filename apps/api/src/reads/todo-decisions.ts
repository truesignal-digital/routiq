import {
  type FleetAttentionLink,
  type ModuleCode,
  type StockOpenWorkItem,
  type TODO_DECISION_CODES,
  type TODO_WORK_CODES,
  type TodoRow,
} from "@routiq/contracts";
import { and, asc, eq, inArray, type SQL } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { WORK_ORDER_COMPLETION_EVENTS } from "../commands/work-order-lookup.js";
import { assets, auditEvents, categories, commands, financialEntries, financialPostings, workOrders } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { lastEvents } from "./actors.js";
import { readableEntrySql } from "./money-scope.js";
import { refusalToAnswerSql } from "./refused-entry.js";
import { serializeMinor } from "./serialize-minor.js";
import { stockToDo } from "./stock-open-work.js";
import { clip, daysSince, type Today } from "./todo-facts.js";

type WaitingCode = (typeof TODO_DECISION_CODES)[number] | (typeof TODO_WORK_CODES)[number];
type RecordKind = Exclude<FleetAttentionLink, { id: null }>["kind"];
type ListKind = Extract<FleetAttentionLink, { id: null }>["kind"];

/** One record this caller may decide or carry on with. */
interface Waiting {
  id: string;
  since: Date;
  branchId: string;
  asset?: { id: string; assetCode: string };
  money?: { currency: string; amountMinor: bigint };
  /** What names the record when it is the only one waiting. */
  facts: TodoRow["params"];
}

/** A decision holds somebody up, so it is marked; work already agreed is not. */
type Links = { one: RecordKind; many: null } | { one: RecordKind | null; many: ListKind };

const LINKS: Readonly<Record<WaitingCode, Links & { severity: TodoRow["severity"] }>> = {
  WORK_ORDERS_TO_APPROVE: { one: "work_order", many: "work_orders_to_approve", severity: "WARNING" },
  REPAIRS_TO_APPROVE: { one: "work_order", many: "work_orders_to_approve", severity: "WARNING" },
  PURCHASE_ORDERS_TO_APPROVE: { one: "purchase_order", many: "purchase_orders", severity: "WARNING" },
  TRANSFERS_TO_APPROVE: { one: "transfer_order", many: "transfer_orders", severity: "WARNING" },
  // A count has no page of its own: one or several, the list decides them.
  COUNTS_TO_APPROVE: { one: null, many: "stock_counts", severity: "WARNING" },
  REPAIRS_TO_FINISH: { one: "work_order", many: "work_orders_to_finish", severity: "INFO" },
  DELIVERIES_TO_RECEIVE: { one: "purchase_order", many: "purchase_orders", severity: "INFO" },
  TRANSFERS_TO_RECEIVE: { one: "transfer_order", many: "transfer_orders", severity: "INFO" },
  TRANSFERS_TO_SEND: { one: "transfer_order", many: "transfer_orders", severity: "INFO" },
  TRANSFERS_TO_SETTLE: { one: "transfer_order", many: "transfer_orders", severity: "WARNING" },
  COUNTS_TO_REDO: { one: null, many: "stock_counts", severity: "WARNING" },
  ORDERS_TO_CORRECT: { one: "purchase_order", many: "purchase_orders", severity: "WARNING" },
  // No list shows only the caller's own refusals: each record has its row.
  COSTS_REFUSED: { one: "work_order", many: null, severity: "WARNING" },
  ENTRIES_REFUSED: { one: "financial_entry", many: null, severity: "WARNING" },
};

const STOCK_STEP_CODES: Readonly<Record<StockOpenWorkItem["step"], WaitingCode>> = {
  DECIDE_COUNT: "COUNTS_TO_APPROVE",
  RECOUNT: "COUNTS_TO_REDO",
  DECIDE_ORDER: "PURCHASE_ORDERS_TO_APPROVE",
  CORRECT_ORDER: "ORDERS_TO_CORRECT",
  RECEIVE_ORDER: "DELIVERIES_TO_RECEIVE",
  DECIDE_TRANSFER: "TRANSFERS_TO_APPROVE",
  DISPATCH_TRANSFER: "TRANSFERS_TO_SEND",
  CONFIRM_ARRIVAL: "TRANSFERS_TO_RECEIVE",
  SETTLE_MISSING: "TRANSFERS_TO_SETTLE",
};

/**
 * One row per kind, or per currency where there is money to add up. A single
 * record is named and opened; several are counted and open their list.
 */
function rowsFor(code: WaitingCode, waiting: readonly Waiting[], today: Today): TodoRow[] {
  const links = LINKS[code];
  const groups = new Map<string, Waiting[]>();
  for (const item of waiting) {
    const key = `${links.many === null ? item.id : ""}${item.money?.currency ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((unordered): TodoRow => {
    const group = unordered.toSorted((a, b) => a.since.getTime() - b.since.getTime());
    const oldest = group[0]!;
    const only = group.length === 1 ? oldest : undefined;
    const record = links.many === null ? oldest : only;
    const money = oldest.money;
    const assetCodes = [...new Set(group.flatMap((item) => (item.asset === undefined ? [] : [item.asset.assetCode])))];
    return {
      code,
      severity: links.severity,
      link:
        links.many === null
          ? { kind: links.one, id: oldest.id, number: null }
          : only !== undefined && links.one !== null
            ? { kind: links.one, id: only.id, number: null }
            : { kind: links.many, id: null, number: null },
      asset: record?.asset ?? null,
      branchId: record?.branchId ?? null,
      since: oldest.since.toISOString(),
      params: {
        count: group.length,
        days: daysSince(oldest.since, today),
        ...(only?.facts ?? {}),
        ...(only === undefined && assetCodes.length > 0 ? { assetCodes } : {}),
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

/**
 * Work orders held back by the approval limit and finished repairs waiting for
 * a yes, never the caller's own; and the repairs somebody can get on with.
 */
async function openWorkOrders(tx: TenantTx, auth: AuthContext, vehicles: SQL) {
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
    .where(and(vehicles, inArray(workOrders.status, ["SUBMITTED", "APPROVED", "COMPLETION_SUBMITTED"])));

  const finished = rows.filter((row) => row.status === "COMPLETION_SUBMITTED");
  const completions = await lastEvents(
    tx,
    auth.workspaceId,
    "work_order",
    finished.map((row) => row.id),
    WORK_ORDER_COMPLETION_EVENTS,
  );
  const approved = rows.filter((row) => row.status === "APPROVED");
  const approvals = await lastEvents(
    tx,
    auth.workspaceId,
    "work_order",
    approved.map((row) => row.id),
    // A repair sent back is to do again, from that moment.
    ["work_order.approved", "work_order.completion_rejected"],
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
    toFinish: approved.map((row): Waiting => ({
      ...shared(row),
      since: approvals.get(row.id)?.occurredAt ?? row.createdAt,
    })),
  };
}

/** Money the caller recorded that an approver refused lately, and that they have not recorded again. */
async function refusedEntries(tx: TenantTx, auth: AuthContext) {
  const rows = await tx
    .select({
      id: financialEntries.id,
      description: financialEntries.description,
      amountMinor: financialEntries.amountMinor,
      currency: financialEntries.currency,
      branchId: financialEntries.branchId,
      since: auditEvents.occurredAt,
      workOrderId: workOrders.id,
      asset: { id: assets.id, assetCode: assets.assetCode },
      category: { categoryLabelFr: categories.labelFr, categoryLabelEn: categories.labelEn },
    })
    .from(financialEntries)
    .innerJoin(
      categories,
      and(eq(categories.workspaceId, financialEntries.workspaceId), eq(categories.id, financialEntries.categoryId)),
    )
    .innerJoin(
      commands,
      and(eq(commands.workspaceId, financialEntries.workspaceId), eq(commands.id, financialEntries.createdByCommandId)),
    )
    .innerJoin(
      auditEvents,
      and(
        eq(auditEvents.workspaceId, financialEntries.workspaceId),
        eq(auditEvents.entityType, "financial_entry"),
        eq(auditEvents.entityId, financialEntries.id),
        eq(auditEvents.eventType, "financial_entry.rejected"),
      ),
    )
    .innerJoin(
      financialPostings,
      and(
        eq(financialPostings.workspaceId, financialEntries.workspaceId),
        eq(financialPostings.financialEntryId, financialEntries.id),
      ),
    )
    .leftJoin(
      workOrders,
      and(eq(workOrders.workspaceId, financialPostings.workspaceId), eq(workOrders.id, financialPostings.workOrderId)),
    )
    .leftJoin(assets, and(eq(assets.workspaceId, workOrders.workspaceId), eq(assets.id, workOrders.assetId)))
    .where(and(readableEntrySql(auth), eq(commands.tenantActorPrincipalId, auth.principalId), refusalToAnswerSql()))
    .orderBy(asc(auditEvents.occurredAt), asc(financialPostings.lineNo));
  // One row per entry: its first line says which repair it was for.
  return [...new Map(rows.toReversed().map((row) => [row.id, row])).values()].map((row) => ({
    entryId: row.id,
    workOrderId: row.workOrderId,
    waiting: {
      branchId: row.branchId,
      since: row.since,
      money: { currency: row.currency, amountMinor: row.amountMinor },
      facts: { ...row.category, ...(row.description === null ? {} : { description: clip(row.description) }) },
    },
    asset: row.asset,
  }));
}

function stockFacts(item: StockOpenWorkItem): Pick<Waiting, "money" | "facts"> {
  if (item.order !== null) {
    const facts = { supplierName: item.order.supplierName };
    // The amount is what a yes is about; whoever receives the delivery counts pieces.
    return item.step === "DECIDE_ORDER"
      ? { money: { currency: item.order.currency, amountMinor: BigInt(item.order.totalMinor) }, facts }
      : { facts };
  }
  if (item.transfer !== null) {
    return { facts: { fromBranch: item.transfer.source.name, toBranch: item.transfer.destination.name } };
  }
  return { facts: item.count === null ? {} : { itemName: item.count.item.name } };
}

/**
 * What waits for this caller outside Money, their yes or their hands: work
 * orders, repairs, purchase orders, transfers and store counts; and the money
 * they recorded that was refused. Only what the command would accept from them,
 * so nobody is sent to decide their own record.
 */
export async function waitingRows(
  tx: TenantTx,
  auth: AuthContext,
  modules: ReadonlySet<ModuleCode>,
  vehicles: SQL,
  today: Today,
  asks: (code: WaitingCode) => boolean,
): Promise<TodoRow[]> {
  const waiting = new Map<WaitingCode, Waiting[]>();
  if (modules.has("MAINTENANCE")) {
    const { toStart, finished, toFinish } = await openWorkOrders(tx, auth, vehicles);
    waiting.set("WORK_ORDERS_TO_APPROVE", toStart);
    waiting.set("REPAIRS_TO_APPROVE", finished);
    waiting.set("REPAIRS_TO_FINISH", toFinish);
  }
  if (modules.has("FINANCE") && (asks("COSTS_REFUSED") || asks("ENTRIES_REFUSED"))) {
    const refused = await refusedEntries(tx, auth);
    waiting.set("ENTRIES_REFUSED", refused.map(({ entryId, waiting: entry }) => ({ id: entryId, ...entry })));
    waiting.set(
      "COSTS_REFUSED",
      refused.flatMap(({ workOrderId, asset, waiting: entry }) =>
        workOrderId === null || !modules.has("MAINTENANCE")
          ? []
          : [{ id: workOrderId, ...entry, ...(asset === null ? {} : { asset }) }],
      ),
    );
  }
  if (modules.has("INVENTORY") && Object.values(STOCK_STEP_CODES).some(asks)) {
    for (const item of await stockToDo(tx, auth, modules)) {
      const code = STOCK_STEP_CODES[item.step];
      waiting.set(code, [
        ...(waiting.get(code) ?? []),
        { id: item.id, branchId: item.branch.id, since: new Date(item.waitingSince), ...stockFacts(item) },
      ]);
    }
  }
  return [...waiting]
    .filter(([code]) => asks(code))
    .flatMap(([code, records]) => rowsFor(code, records, today));
}
