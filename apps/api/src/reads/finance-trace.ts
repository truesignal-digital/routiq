import {
  canReadLedger,
  financeTraceQuery,
  financeTraceResponse,
  MONEY_OVERVIEW_READER_ROLES,
  type FinanceTracePart,
  type FinanceTraceQuery,
  type FinanceTraceResponse,
} from "@routiq/contracts";
import { and, desc, eq, inArray, isNull, ne, notInArray, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import {
  assets,
  categories,
  commands,
  financialEntries,
  financialPostings,
  inventoryItems,
  postingPeriods,
  stockMovements,
  workspaces,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { defineRead } from "./define-read.js";
import { eventCountSql } from "./entry-cancellation.js";
import { ordinaryEntrySql } from "./entry-kind.js";
import { entryAssetCodesSql } from "./finance.js";
import { entryJoin, postedLineConditions, within } from "./finance-overview.js";
import { entryDecisionSteps } from "./next-step.js";
import { invalidRequest, notFound, ReadRefusal } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";

type Direction = "REVENUE" | "EXPENSE";
type Level = FinanceTraceResponse["level"];
type CategoryRow = { id: string; code: string; labelFr: string; labelEn: string };
type VehicleRow = NonNullable<FinanceTraceResponse["vehicle"]>;

const CATEGORY_KIND = { REVENUE: "REVENUE_CATEGORY", EXPENSE: "EXPENSE_CATEGORY" } as const;

const toCategory = ({ code, labelFr, labelEn }: CategoryRow) => ({ code, labelFr, labelEn });

function levelOf(query: FinanceTraceQuery): Level {
  if (query.by === "VEHICLE") return "VEHICLES";
  if (query.of === "PROFIT") return "DIRECTIONS";
  return query.category === undefined ? "CATEGORIES" : "ENTRIES";
}

/**
 * One entry and its cancellation are one event: they share the date, the
 * vehicle and the category, so together they are worth 0 wherever they count.
 */
const eventId = sql<string>`coalesce(${financialEntries.reversesEntryId}, ${financialEntries.id})`;

const absolute = (value: bigint) => (value < 0n ? -value : value);

/** The lines the level counts, less what the query leaves out. By id, so it reads postings alone. */
async function narrowing(tx: TenantTx, auth: AuthContext, query: FinanceTraceQuery) {
  const lines: SQL[] = [];
  let category: CategoryRow | null = null;
  if (query.assetId === "NONE") lines.push(isNull(financialPostings.assetId));
  else if (query.assetId !== undefined) lines.push(eq(financialPostings.assetId, query.assetId));
  if (query.vehicleBranchId !== undefined) {
    lines.push(
      inArray(
        financialPostings.assetId,
        tx
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.workspaceId, auth.workspaceId), eq(assets.branchId, query.vehicleBranchId))),
      ),
    );
  }
  const codes = [...(query.category === undefined ? [] : [query.category]), ...(query.exceptCategories ?? [])];
  if (codes.length > 0) {
    // Revenue and expense categories may share a code; the figure tells them apart.
    const kinds = query.of === "PROFIT" ? Object.values(CATEGORY_KIND) : [CATEGORY_KIND[query.of]];
    const rows = await tx
      .select({ id: categories.id, code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
      .from(categories)
      .where(
        and(
          eq(categories.workspaceId, auth.workspaceId),
          inArray(categories.kind, kinds),
          inArray(categories.code, codes),
        ),
      );
    if (query.category !== undefined) {
      const named = rows.filter((row) => row.code === query.category);
      category = named[0] ?? null;
      if (category === null) throw notFound();
      lines.push(inArray(financialPostings.categoryId, named.map((row) => row.id)));
    }
    const except = rows.filter((row) => query.exceptCategories?.includes(row.code)).map((row) => row.id);
    if (except.length > 0) lines.push(notInArray(financialPostings.categoryId, except));
  }
  return { lines, category };
}

async function loadVehicle(
  tx: TenantTx,
  auth: AuthContext,
  assetId: string,
): Promise<{ row: VehicleRow; inScope: boolean }> {
  const [asset] = await tx
    .select({
      assetId: assets.id,
      assetCode: assets.assetCode,
      registrationNumber: assets.registrationNumber,
      branchId: assets.branchId,
    })
    .from(assets)
    .where(and(eq(assets.workspaceId, auth.workspaceId), eq(assets.id, assetId)));
  if (asset === undefined) throw notFound();
  const { branchId, ...row } = asset;
  return { row, inScope: auth.branchScope === "ALL" || auth.branchScope.includes(branchId) };
}

function postedIn(tx: TenantTx, auth: AuthContext, periodCode: string): SQL {
  return inArray(
    financialEntries.postingPeriodId,
    tx
      .select({ id: postingPeriods.id })
      .from(postingPeriods)
      .where(and(eq(postingPeriods.workspaceId, auth.workspaceId), eq(postingPeriods.periodCode, periodCode))),
  );
}

async function loadTrace(
  tx: TenantTx,
  auth: AuthContext,
  query: FinanceTraceQuery,
): Promise<FinanceTraceResponse> {
  const [workspace] = await tx
    .select({ currency: workspaces.defaultCurrency })
    .from(workspaces)
    .where(eq(workspaces.id, auth.workspaceId));
  const currency = workspace?.currency ?? "XAF";
  const { lines, category } = await narrowing(tx, auth, query);
  const vehicle =
    query.assetId === undefined || query.assetId === "NONE" ? null : await loadVehicle(tx, auth, query.assetId);

  const { readable, posted } = postedLineConditions(auth, query.branchId, currency);
  // What a store part cost is news for the truck it went on; for the company it moved no money.
  const aboutVehicles =
    vehicle !== null || query.vehicleBranchId !== undefined || query.by === "VEHICLE";
  const direction = query.of === "PROFIT" ? [] : [eq(financialEntries.direction, query.of)];
  const waitingScope = [within(query), ...direction];
  const scope = query.periodCode === undefined ? waitingScope : [postedIn(tx, auth, query.periodCode), ...direction];
  const counted = and(...posted, ...scope, ...lines, ...(aboutVehicles ? [] : [ordinaryEntrySql()]))!;

  const level = levelOf(query);
  const { amount, entryCount, parts } =
    level === "ENTRIES"
      ? await entryParts(tx, auth, counted, query.limit)
      : await groupedParts(tx, auth, counted, level, query);

  const notCounted = await loadNotCounted(tx, auth, {
    readable,
    scope,
    waitingScope,
    lines,
    currency,
    limit: query.limit,
  });
  // Another branch's vehicle has no name here unless its money is already in reach.
  if (vehicle !== null && !vehicle.inScope && entryCount === 0 && notCounted.waiting.count === 0) throw notFound();

  return {
    currency,
    of: query.of,
    from: query.from,
    to: query.to,
    vehicle: vehicle?.row ?? null,
    category: category === null ? null : toCategory(category),
    amountMinor: serializeMinor(amount),
    entryCount,
    level,
    parts,
    notCounted,
  };
}

interface LevelParts {
  amount: bigint;
  entryCount: number;
  parts: FinanceTracePart[];
}

/**
 * The level's groups and their total in one statement: under READ COMMITTED
 * two statements could straddle a new entry, and the parts would not add up.
 */
async function groupedParts(
  tx: TenantTx,
  auth: AuthContext,
  counted: SQL,
  level: Exclude<Level, "ENTRIES">,
  query: FinanceTraceQuery,
): Promise<LevelParts> {
  const key =
    level === "VEHICLES"
      ? sql<string | null>`${financialPostings.assetId}`
      : level === "CATEGORIES"
        ? sql<string | null>`${financialPostings.categoryId}`
        : sql<string | null>`null::uuid`;
  const ordinary = sql<boolean>`bool_or(${ordinaryEntrySql()})`;
  const events = tx.$with("events").as(
    tx
      .select({
        key: key.as("key"),
        direction: financialEntries.direction,
        event: eventId.as("event"),
        ordinary: ordinary.as("ordinary"),
        amount: sql<string>`sum(${financialPostings.amountMinor})`.as("amount"),
      })
      .from(financialPostings)
      .innerJoin(financialEntries, entryJoin)
      .where(counted)
      .groupBy(sql`1`, sql`2`, sql`3`)
      // A store part's cost that stays inside the group moves nothing in it.
      .having(sql`${ordinary} or sum(${financialPostings.amountMinor}) <> 0`),
  );
  const rows = await tx
    .with(events)
    .select({
      key: events.key,
      direction: events.direction,
      amountMinor: sql<string>`sum(${events.amount})::text`,
      entryCount: sql<number>`count(*)::int`,
      allEntries: sql<number>`(select count(distinct ${sql.identifier("event")}) filter (where ${sql.identifier("ordinary")}) from ${sql.identifier("events")})::int`,
    })
    .from(events)
    .groupBy(events.key, events.direction);

  const groups = rows.map((row) => ({
    key: row.key,
    direction: row.direction,
    amount: query.of === "PROFIT" && row.direction === "EXPENSE" ? -BigInt(row.amountMinor) : BigInt(row.amountMinor),
    entryCount: row.entryCount,
  }));
  const amount = groups.reduce((sum, group) => sum + group.amount, 0n);
  const entryCount = rows[0]?.allEntries ?? 0;
  if (rows.length === 0) return { amount, entryCount, parts: [] };

  const directions: readonly Direction[] = query.of === "PROFIT" ? ["REVENUE", "EXPENSE"] : [query.of];
  const ofDirection = (direction: Direction, among: typeof groups) => {
    const group = among.find((candidate) => candidate.direction === direction);
    return { direction, amountMinor: serializeMinor(group?.amount ?? 0n), entryCount: group?.entryCount ?? 0 };
  };

  if (level === "DIRECTIONS") {
    return {
      amount,
      entryCount,
      parts: directions.map((direction) => ({ kind: "DIRECTION", ...ofDirection(direction, groups) })),
    };
  }

  const keys = [...new Set(groups.flatMap((group) => (group.key === null ? [] : [group.key])))];
  if (level === "CATEGORIES") {
    const named = await tx
      .select({ id: categories.id, code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
      .from(categories)
      .where(and(eq(categories.workspaceId, auth.workspaceId), inArray(categories.id, keys)));
    const byId = new Map(named.map((row) => [row.id, row]));
    return {
      amount,
      entryCount,
      parts: groups
        // As on the page: a category whose every entry was cancelled says nothing.
        .filter((group) => group.amount !== 0n)
        .sort((a, b) => compare(b.amount, a.amount))
        .map((group) => ({
          kind: "CATEGORY",
          category: toCategory(byId.get(group.key!)!),
          amountMinor: serializeMinor(group.amount),
          entryCount: group.entryCount,
        })),
    };
  }

  const named = await tx
    .select({ assetId: assets.id, assetCode: assets.assetCode, registrationNumber: assets.registrationNumber })
    .from(assets)
    .where(and(eq(assets.workspaceId, auth.workspaceId), inArray(assets.id, keys)));
  const vehicles = named
    .map((row) => {
      const own = groups.filter((group) => group.key === row.assetId);
      return {
        row,
        moved: own.some((group) => group.amount !== 0n),
        amount: own.reduce((sum, group) => sum + group.amount, 0n),
        entryCount: own.reduce((sum, group) => sum + group.entryCount, 0),
      };
    })
    .filter((line) => line.moved)
    // Losses first under Profit, the largest first under Revenue or Expenses.
    .sort(
      (a, b) =>
        (query.of === "PROFIT" ? compare(a.amount, b.amount) : compare(b.amount, a.amount)) ||
        a.row.assetCode.localeCompare(b.row.assetCode),
    );
  const without = groups.filter((group) => group.key === null);
  return {
    amount,
    entryCount,
    parts: [
      ...vehicles.map((line): FinanceTracePart => ({
        kind: "VEHICLE",
        vehicle: line.row,
        amountMinor: serializeMinor(line.amount),
        entryCount: line.entryCount,
      })),
      ...directions
        .map((direction): FinanceTracePart => ({ kind: "NO_VEHICLE", ...ofDirection(direction, without) }))
        .filter((part) => part.amountMinor !== 0),
    ],
  };
}

const compare = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** The events of the level, largest first, with a line for those beyond `limit`. */
async function entryParts(tx: TenantTx, auth: AuthContext, counted: SQL, limit: number): Promise<LevelParts> {
  const ordinary = sql`bool_or(${ordinaryEntrySql()})`;
  const total = sql`sum(${financialPostings.amountMinor})`;
  const rows = await tx
    .select({
      event: eventId,
      amountMinor: sql<string>`${total}::text`,
      allMinor: sql<string>`(sum(${total}) over ())::text`,
      allRows: sql<number>`(count(*) over ())::int`,
      allEntries: sql<number>`(sum((${ordinary})::int) over ())::int`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .where(counted)
    .groupBy(sql`1`)
    .having(sql`${ordinary} or ${total} <> 0`)
    .orderBy(sql`abs(${total}) desc`, sql`max(${financialEntries.economicDate}) desc`, sql`1`)
    .limit(limit);
  const first = rows[0];
  if (first === undefined) return { amount: 0n, entryCount: 0, parts: [] };

  const facts = await entryFacts(tx, auth, rows.map((row) => row.event));
  const parts = rows.map((row): FinanceTracePart => {
    const { status, amountMinor: whole, branchId: _branch, makerId: _maker, ...entry } = facts.get(row.event)!;
    const amount = BigInt(row.amountMinor);
    const cancelled = status === "REVERSED";
    return {
      kind: "ENTRY",
      ...entry,
      amountMinor: serializeMinor(amount),
      wholeAmountMinor: cancelled || entry.stockMovement !== null || whole === amount ? null : serializeMinor(whole),
      cancelled,
    };
  });
  const amount = BigInt(first.allMinor);
  const shown = rows.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n);
  if (first.allRows > rows.length) {
    parts.push({ kind: "REST", amountMinor: serializeMinor(amount - shown), entryCount: first.allRows - rows.length });
  }
  return { amount, entryCount: first.allEntries, parts };
}

/** What a row says about each entry, by id. */
async function entryFacts(tx: TenantTx, auth: AuthContext, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, never>();
  const rows = await tx
    .select({
      entryId: financialEntries.id,
      entryNumber: financialEntries.entryNumber,
      direction: financialEntries.direction,
      status: financialEntries.status,
      amountMinor: financialEntries.amountMinor,
      economicDate: financialEntries.economicDate,
      branchId: financialEntries.branchId,
      makerId: commands.initiatedByPrincipalId,
      category: { code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn },
      description: financialEntries.description,
      counterpartyName: financialEntries.counterpartyName,
      assetCodes: entryAssetCodesSql(),
      stockMovement: sql<{ itemName: string; quantity: number } | null>`(
        select json_build_object('itemName', ${inventoryItems.name}, 'quantity', abs(${stockMovements.quantity}))
        from ${stockMovements}
        inner join ${inventoryItems} on ${inventoryItems.workspaceId} = ${stockMovements.workspaceId}
          and ${inventoryItems.id} = ${stockMovements.itemId}
        where ${financialEntries.entryKind} = 'ALLOCATION'
          and ${stockMovements.workspaceId} = ${financialEntries.workspaceId}
          and ${stockMovements.financialEntryId} = ${financialEntries.id}
        limit 1
      )`,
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
    .where(and(eq(financialEntries.workspaceId, auth.workspaceId), inArray(financialEntries.id, [...ids])));
  return new Map(rows.map((row) => [row.entryId, row]));
}

/**
 * What the figure leaves out: entries waiting for approval, by the same rule
 * as the overview's `waitingApproval`, each with who decides it.
 */
async function loadNotCounted(
  tx: TenantTx,
  auth: AuthContext,
  input: { readable: SQL[]; scope: SQL[]; waitingScope: SQL[]; lines: SQL[]; currency: string; limit: number },
): Promise<FinanceTraceResponse["notCounted"]> {
  const { readable, scope, waitingScope, lines, currency, limit } = input;
  const ofEntry = and(
    eq(financialPostings.workspaceId, financialEntries.workspaceId),
    eq(financialPostings.financialEntryId, financialEntries.id),
    ...lines,
  )!;
  const matches =
    lines.length === 0 ? [] : [sql`exists (select 1 from ${financialPostings} where ${ofEntry})`];
  const share =
    lines.length === 0
      ? sql`abs(${financialEntries.amountMinor})`
      : sql`abs((select sum(${financialPostings.amountMinor}) from ${financialPostings} where ${ofEntry}))`;

  const waitingIn = (direction: "REVENUE" | "EXPENSE") =>
    sql<string>`(coalesce(sum(${share}) filter (where ${eq(financialEntries.direction, direction)}) over (), 0))::text`;

  const waiting = await tx
    .select({
      id: financialEntries.id,
      amountMinor: sql<string>`${share}::text`,
      allRows: sql<number>`(count(*) over ())::int`,
      revenueMinor: waitingIn("REVENUE"),
      expenseMinor: waitingIn("EXPENSE"),
    })
    .from(financialEntries)
    .where(
      and(
        ...readable,
        ...waitingScope,
        ...matches,
        ordinaryEntrySql(),
        eq(financialEntries.status, "SUBMITTED"),
        eq(financialEntries.currency, currency),
      ),
    )
    .orderBy(desc(share), financialEntries.id)
    .limit(limit);
  const facts = await entryFacts(tx, auth, waiting.map((row) => row.id));
  const rows = waiting.map((row) => ({ fact: facts.get(row.id)!, share: BigInt(row.amountMinor) }));
  const steps = await entryDecisionSteps(
    tx,
    auth,
    rows.map(({ fact }) => ({ branchId: fact.branchId, amountMinor: absolute(fact.amountMinor), makerId: fact.makerId })),
  );

  const [other] = await tx
    .select({ count: eventCountSql })
    .from(financialEntries)
    .where(
      and(
        ...readable,
        ...scope,
        ...matches,
        ordinaryEntrySql(),
        inArray(financialEntries.status, ["POSTED", "REVERSED"]),
        ne(financialEntries.currency, currency),
      ),
    );

  const revenue = BigInt(waiting[0]?.revenueMinor ?? "0");
  const expense = BigInt(waiting[0]?.expenseMinor ?? "0");

  return {
    waiting: {
      count: waiting[0]?.allRows ?? 0,
      amountMinor: serializeMinor(revenue + expense),
      revenueMinor: serializeMinor(revenue),
      expenseMinor: serializeMinor(expense),
      entries: rows.map(({ fact, share: amount }, index) => {
        const { status: _status, amountMinor: _whole, branchId: _branch, makerId: _maker, ...entry } = fact;
        const step = steps[index]!;
        return { ...entry, amountMinor: serializeMinor(amount), waitsFor: step.people, others: step.others };
      }),
    },
    otherCurrencyEntries: other?.count ?? 0,
  };
}

/**
 * `GET /v1/finance/trace`: how a money figure was reached, one level at a
 * time. Open to whoever sees the figure (`MONEY_OVERVIEW_READER_ROLES`), over
 * the same lines. The cashier's page shows no profit and no money by vehicle,
 * so neither can be asked for here: a vehicle's revenue and expenses would add
 * up to the profit the page withholds.
 */
export function registerFinanceTraceReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/finance/trace",
      module: "FINANCE",
      roles: MONEY_OVERVIEW_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, modules, read }) => {
      const parsed = financeTraceQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const query = parsed.data;
      const byVehicle =
        query.by === "VEHICLE" || query.assetId !== undefined || query.vehicleBranchId !== undefined;
      if (!canReadLedger(auth.role) && (query.of === "PROFIT" || byVehicle)) {
        throw new ReadRefusal(403, "ROLE_FORBIDDEN");
      }
      if (byVehicle && !modules.has("ASSETS")) {
        throw new ReadRefusal(403, "MODULE_DISABLED", { module: "ASSETS" });
      }
      return financeTraceResponse.parse(await read((tx) => loadTrace(tx, auth, query)));
    },
  );
}
