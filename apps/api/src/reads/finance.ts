import {
  financialEntryDetail,
  financialEntryFilters,
  ledgerEntryStatuses,
  financialEntryListResponse,
  listQuery,
  pendingApprovalsResponse,
  periodsResponse,
  type CancellationReasonCode,
  type FinancialEntryListItem,
  type ListSort,
} from "@routiq/contracts";
import { entryEvidenceState } from "@routiq/domain";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lt, lte, not, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import { currentPeriodCode } from "../commands/periods.js";
import type { Db } from "../db/client.js";
import {
  activities,
  assets,
  categories,
  commands,
  financialEntries,
  financialPostings,
  inventoryItems,
  postingPeriods,
  principals,
  stockMovements,
  workOrders,
} from "../db/schema.js";
import { commandActors, lastEvents, toActor } from "./actors.js";
import { evidenceStillDueSql } from "./asset-attention.js";
import {
  entryArtifactCountSql,
  entryEvidenceFiles,
  entryImportedSql,
  entryEvidenceMissingSql,
} from "./entry-evidence.js";
import {
  countPendingOutsideBranch,
  directionDecidesEntries,
  entryApprovers,
  pendingApprovalConditions,
} from "./approvals-queue.js";
import {
  afterKeyset,
  bindBigint,
  bindDate,
  bindText,
  decodeColumnCursor,
  encodeKeysetCursor,
  isInt64Text,
  isIsoDate,
  keysetOrderBy,
  microsecondKey,
  timestampKeyset,
  type KeysetColumn,
  type KeysetValue,
} from "./cursor.js";
import { defineRead, ENTRIES_GATE, LEDGER_GATE } from "./define-read.js";
import {
  cancelledBySql,
  cancelsSql,
  eventCountSql,
  foldedCancellationSql,
  toEntryCancellation,
} from "./entry-cancellation.js";
import type { AuthContext } from "../auth/types.js";
import { likePattern } from "./like-pattern.js";
import type { TenantTx } from "../db/tenant.js";
import { canReadEntry, readableEntrySql } from "./money-scope.js";
import { ordinaryEntrySql } from "./entry-kind.js";
import { sendReadFailure } from "./read-gate.js";
import { recordedAgainAfter, refusalToAnswerSql } from "./refused-entry.js";
import { serializeMinor } from "./serialize-minor.js";
import { settlementStates } from "./settlements.js";
import { workspaceTimezone } from "./workspace-day.js";

const entrySortFields = [
  "economicDate",
  "postedAt",
  "amount",
  "entryNumber",
] as const;
type EntrySortField = (typeof entrySortFields)[number];

/** Wire-compatible with the fixed order this read shipped with. */
const defaultEntrySort: ListSort<EntrySortField> = {
  field: "postedAt",
  direction: "desc",
};

const entrySortColumns: Record<EntrySortField, KeysetColumn> = {
  economicDate: { column: financialEntries.economicDate, bind: bindDate, accepts: isIsoDate },
  // Null until an entry posts, so the null tail is part of this ordering.
  postedAt: timestampKeyset(financialEntries.postedAt, { nullable: true }),
  // The entry's own SIGNED total. Postings sum to it by invariant (§3.4), so
  // there is nothing to aggregate — and a reversal sorts below its original.
  amount: { column: financialEntries.amountMinor, bind: bindBigint, accepts: isInt64Text },
  entryNumber: { column: financialEntries.entryNumber, bind: bindText },
};

interface EntrySortRow {
  economicDate: string;
  /** `postedAt` as microsecond keyset text. */
  postedAtKey: string | null;
  amountMinor: bigint;
  entryNumber: string;
}

function entrySortValue(field: EntrySortField, row: EntrySortRow): KeysetValue {
  switch (field) {
    case "economicDate":
      return row.economicDate;
    case "postedAt":
      return row.postedAtKey;
    // Minor units are bigint; a string survives the round trip exactly.
    case "amount":
      return row.amountMinor.toString();
    case "entryNumber":
      return row.entryNumber;
  }
}

// Read-side list conventions live in ADR-0003: Zod-validated filters, keyset
// pagination on a stable sort key, server-bounded limits. This response keeps
// `entries` where new resources use `items` — the legacy key documented there.
const listQuerySchema = listQuery(
  financialEntryFilters.shape,
  { sortFields: entrySortFields },
);

const approvalSortFields = ["submittedAt", "amount", "entryNumber"] as const;
type ApprovalSortField = (typeof approvalSortFields)[number];

/** Oldest first: the queue's honest order, and what this read always returned. */
const defaultApprovalSort: ListSort<ApprovalSortField> = {
  field: "submittedAt",
  direction: "asc",
};

const approvalSortColumns: Record<ApprovalSortField, KeysetColumn> = {
  submittedAt: timestampKeyset(financialEntries.createdAt),
  amount: { column: financialEntries.amountMinor, bind: bindBigint, accepts: isInt64Text },
  entryNumber: { column: financialEntries.entryNumber, bind: bindText },
};

interface ApprovalSortRow {
  /** `submittedAt` as microsecond keyset text. */
  submittedAtKey: string;
  amountMinor: bigint;
  entryNumber: string;
}

function approvalSortValue(
  field: ApprovalSortField,
  row: ApprovalSortRow,
): KeysetValue {
  switch (field) {
    case "submittedAt":
      return row.submittedAtKey;
    case "amount":
      return row.amountMinor.toString();
    case "entryNumber":
      return row.entryNumber;
  }
}

/** The page size this read has always returned; kept as the default so a
 * paramless call is byte-for-byte what it was before pagination landed. */
const APPROVALS_PAGE_SIZE = 100;

// `branchId` is the client's own narrowing of a queue that otherwise spans the
// caller's whole scope — a decision queue defaults to every branch, because
// pending work hidden by an ambient filter is work nobody decides.
const approvalsQuerySchema = listQuery(
  { branchId: z.uuid().optional() },
  {
    sortFields: approvalSortFields,
    defaultLimit: APPROVALS_PAGE_SIZE,
    maxLimit: APPROVALS_PAGE_SIZE,
  },
);

/** The first day of `YYYY-MM` and of the month after it, as ISO dates. */
export function monthBounds(month: string): { from: string; to: string } {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const nextYear = monthNumber === 12 ? year + 1 : year;
  const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
  return {
    from: `${month}-01`,
    to: `${nextYear}-${String(nextMonth).padStart(2, "0")}-01`,
  };
}

export type EntryFilters = Omit<z.infer<typeof financialEntryFilters>, "view">;

/**
 * The rows `/v1/finance/entries` lists for these filters, before folding and
 * paging: the caller's workspace, branch and money scope (#264), then each
 * filter. Reads `postingPeriods` as the list joins it. The Excel export (#429)
 * reads through this too, so the file and the list cannot disagree.
 */
export function entryFilterConditions(
  auth: AuthContext,
  filters: EntryFilters,
  options: { withAllocations?: boolean } = {},
): SQL[] {
  const {
    status,
    direction,
    periodCode,
    economicMonth,
    economicFrom,
    economicTo,
    evidence,
    assetId,
    vehicle,
    search,
    branchId,
    supplier,
    category,
    recordedBy,
    refused,
  } = filters;
  const conditions: SQL[] = [readableEntrySql(auth)];
  // Money lists money that moved. An allocation entry (a part's cost moved
  // from the store to a vehicle, #758) is listed only on that vehicle's
  // Money, where it is how the vehicle sees its parts once. It pays no
  // supplier, so a supplier-spend drill-down never lists it.
  if (!(options.withAllocations === true && assetId && !supplier)) {
    conditions.push(ordinaryEntrySql());
  }
  if (branchId) {
    conditions.push(eq(financialEntries.branchId, branchId));
  }
  if (status === "LEDGER") {
    conditions.push(inArray(financialEntries.status, [...ledgerEntryStatuses]));
  } else if (status) {
    conditions.push(eq(financialEntries.status, status));
  }
  if (direction) {
    conditions.push(eq(financialEntries.direction, direction));
  }
  if (periodCode) {
    conditions.push(eq(postingPeriods.periodCode, periodCode));
  }
  if (economicMonth) {
    const { from, to } = monthBounds(economicMonth);
    conditions.push(gte(financialEntries.economicDate, from));
    conditions.push(lt(financialEntries.economicDate, to));
  }
  if (economicFrom) {
    conditions.push(gte(financialEntries.economicDate, economicFrom));
  }
  if (economicTo) {
    conditions.push(lte(financialEntries.economicDate, economicTo));
  }
  if (evidence === "MISSING") {
    conditions.push(entryEvidenceMissingSql());
  }
  // A supplier-spend row opens its entries (ADR-0016): by id, or NONE for the
  // entries that name no supplier from the list.
  if (supplier === "NONE") {
    conditions.push(isNull(financialEntries.partyId));
  } else if (supplier) {
    conditions.push(eq(financialEntries.partyId, supplier));
  }
  if (category) {
    conditions.push(sql`exists (
      select 1 from ${categories}
      where ${categories.workspaceId} = ${financialEntries.workspaceId}
        and ${categories.id} = ${financialEntries.categoryId}
        and ${categories.code} = ${category}
    )`);
  }
  if (recordedBy === "ME") {
    conditions.push(sql`exists (
      select 1 from ${commands}
      where ${commands.workspaceId} = ${financialEntries.workspaceId}
        and ${commands.id} = ${financialEntries.createdByCommandId}
        and ${commands.initiatedByPrincipalId} = ${auth.principalId}
    )`);
  }
  if (refused === "OPEN") conditions.push(refusalToAnswerSql());
  // EXISTS, not a join: an entry may carry several postings on the same
  // asset, and duplicated rows would corrupt the keyset page size. Correlated
  // on workspace_id as well as the entry id, so it only sees the caller's tenant.
  if (assetId) {
    conditions.push(sql`exists (
      select 1 from ${financialPostings}
      where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
        and ${financialPostings.financialEntryId} = ${financialEntries.id}
        and ${financialPostings.assetId} = ${assetId}
    )`);
  }
  if (vehicle === "NONE") {
    conditions.push(sql`not exists (
      select 1 from ${financialPostings}
      where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
        and ${financialPostings.financialEntryId} = ${financialEntries.id}
        and ${financialPostings.assetId} is not null
    )`);
  }
  if (search) conditions.push(entryMatchesSql(auth, search));
  return conditions;
}

/** Only what the entry's own line shows, so a match never hints at a value the caller cannot read. */
function entryMatchesSql(auth: AuthContext, search: string): SQL {
  const pattern = likePattern(search);
  return or(
    ilike(financialEntries.entryNumber, pattern),
    ilike(financialEntries.description, pattern),
    ilike(financialEntries.counterpartyName, pattern),
    sql`exists (
      select 1 from ${categories}
      where ${categories.workspaceId} = ${financialEntries.workspaceId}
        and ${categories.id} = ${financialEntries.categoryId}
        and (${ilike(categories.labelFr, pattern)} or ${ilike(categories.labelEn, pattern)})
    )`,
    // The original's line names its cancellation (#427), whose own line is folded away.
    sql`${cancelledBySql(auth)}->>'entryNumber' ilike ${pattern}`,
    // An allocation's line is named by the part it moved (#758).
    sql`exists (
      select 1 from ${stockMovements}
      inner join ${inventoryItems}
        on ${inventoryItems.workspaceId} = ${stockMovements.workspaceId}
        and ${inventoryItems.id} = ${stockMovements.itemId}
      where ${financialEntries.entryKind} = 'ALLOCATION'
        and ${stockMovements.workspaceId} = ${financialEntries.workspaceId}
        and ${stockMovements.financialEntryId} = ${financialEntries.id}
        and ${ilike(inventoryItems.name, pattern)}
    )`,
  )!;
}

/**
 * A line carrying a value in `column`. A work order's lines are its expense
 * lines: revenue that named an order before #432 refused it links to none.
 */
function attributedSql(
  column: typeof financialPostings.activityId | typeof financialPostings.workOrderId,
): SQL {
  return column === financialPostings.workOrderId
    ? sql`${column} is not null and ${financialPostings.direction} = 'EXPENSE'`
    : sql`${column} is not null`;
}

/**
 * The vehicle's lines of the outer entry, first by line number, carrying a
 * value in `column` — the attribution the Money tab links an entry to.
 */
function firstAssetLineSql(
  assetId: string,
  column: typeof financialPostings.activityId | typeof financialPostings.workOrderId,
): SQL {
  return sql`(
    select ${column} from ${financialPostings}
    where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
      and ${financialPostings.financialEntryId} = ${financialEntries.id}
      and ${financialPostings.assetId} = ${assetId}
      and ${attributedSql(column)}
    order by ${financialPostings.lineNo}
    limit 1
  )`;
}

/**
 * The entry's first line, by line number, carrying a value in `column`: what
 * the entry as a whole belongs to, on any vehicle (#87).
 */
function firstLineSql(
  column: typeof financialPostings.activityId | typeof financialPostings.workOrderId,
): SQL {
  return sql`(
    select ${column} from ${financialPostings}
    where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
      and ${financialPostings.financialEntryId} = ${financialEntries.id}
      and ${attributedSql(column)}
    order by ${financialPostings.lineNo}
    limit 1
  )`;
}

/** The vehicles an entry's lines name, by code. Reads `financialEntries` as the outer row. */
export function entryAssetCodesSql(): SQL<string[]> {
  return sql<string[]>`array(
    select distinct ${assets.assetCode} from ${financialPostings}
    inner join ${assets} on ${assets.workspaceId} = ${financialPostings.workspaceId}
      and ${assets.id} = ${financialPostings.assetId}
    where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
      and ${financialPostings.financialEntryId} = ${financialEntries.id}
    order by 1
  )`;
}

/** The same vehicles with their plates, in the order of their codes. */
function entryVehiclesSql(): SQL<FinancialEntryListItem["vehicles"]> {
  return sql<FinancialEntryListItem["vehicles"]>`(
    select coalesce(json_agg(json_build_object('assetCode', v.asset_code, 'registrationNumber', v.registration_number) order by v.asset_code), '[]'::json)
    from (
      select distinct ${assets.assetCode} as asset_code, ${assets.registrationNumber} as registration_number
      from ${financialPostings}
      inner join ${assets} on ${assets.workspaceId} = ${financialPostings.workspaceId}
        and ${assets.id} = ${financialPostings.assetId}
      where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
        and ${financialPostings.financialEntryId} = ${financialEntries.id}
    ) v
  )`;
}

/**
 * The trip and the work order an entry belongs to, for every row of the list,
 * the approvals queue and the detail. The work order's vehicle comes along
 * because the order opens in that vehicle's workspace. Reads `financialEntries`
 * as the outer row.
 */
function entryLinkColumns() {
  return {
    linkActivityId: sql<string | null>`${firstLineSql(financialPostings.activityId)}`,
    linkActivityNumber: sql<string | null>`(
      select ${activities.activityNumber} from ${activities}
      where ${activities.workspaceId} = ${financialEntries.workspaceId}
        and ${activities.id} = ${firstLineSql(financialPostings.activityId)}
    )`,
    linkWorkOrderId: sql<string | null>`${firstLineSql(financialPostings.workOrderId)}`,
    linkWorkOrderAssetId: sql<string | null>`(
      select ${workOrders.assetId} from ${workOrders}
      where ${workOrders.workspaceId} = ${financialEntries.workspaceId}
        and ${workOrders.id} = ${firstLineSql(financialPostings.workOrderId)}
    )`,
    linkWorkOrderNumber: sql<number | null>`(
      select ${workOrders.number} from ${workOrders}
      where ${workOrders.workspaceId} = ${financialEntries.workspaceId}
        and ${workOrders.id} = ${firstLineSql(financialPostings.workOrderId)}
    )`,
    linkWorkOrderDescription: sql<string | null>`(
      select ${workOrders.description} from ${workOrders}
      where ${workOrders.workspaceId} = ${financialEntries.workspaceId}
        and ${workOrders.id} = ${firstLineSql(financialPostings.workOrderId)}
    )`,
  };
}

interface EntryLinkRow {
  linkActivityId: string | null;
  linkActivityNumber: string | null;
  linkWorkOrderId: string | null;
  linkWorkOrderAssetId: string | null;
  linkWorkOrderNumber: number | null;
  linkWorkOrderDescription: string | null;
}

function toEntryLinks(row: EntryLinkRow): FinancialEntryListItem["links"] {
  return {
    activityId: row.linkActivityId,
    activityNumber: row.linkActivityNumber,
    workOrderId: row.linkWorkOrderId,
    workOrderAssetId: row.linkWorkOrderAssetId,
    workOrderNumber: row.linkWorkOrderNumber,
    workOrderDescription: row.linkWorkOrderDescription,
  };
}

/**
 * The columns every entry row carries, list and approvals queue alike, so the
 * two can never drift apart. Reads `categories`, `postingPeriods`, `commands`
 * and `principals` as the queries below join them.
 */
function entryItemColumns(assetId: string | undefined) {
  return {
    id: financialEntries.id,
    entryNumber: financialEntries.entryNumber,
    direction: financialEntries.direction,
    status: financialEntries.status,
    categoryCode: categories.code,
    categoryLabelFr: categories.labelFr,
    categoryLabelEn: categories.labelEn,
    categoryLayer: categories.profitabilityLayer,
    evidencePolicy: categories.evidencePolicy,
    amountMinor: financialEntries.amountMinor,
    currency: financialEntries.currency,
    economicDate: financialEntries.economicDate,
    postingPeriodCode: postingPeriods.periodCode,
    isLatePosting: financialEntries.isLatePosting,
    branchId: financialEntries.branchId,
    description: financialEntries.description,
    vehicles: entryVehiclesSql(),
    counterpartyName: financialEntries.counterpartyName,
    supplierId: financialEntries.partyId,
    paymentMethod: financialEntries.paymentMethod,
    paymentReference: financialEntries.paymentReference,
    estimateStatus: financialEntries.estimateStatus,
    postedAt: financialEntries.postedAt,
    rowVersion: financialEntries.rowVersion,
    reversesEntryId: financialEntries.reversesEntryId,
    entryKind: financialEntries.entryKind,
    // An allocation entry's movement: the part and the quantity (#758).
    stockMovement: sql<StockMovementRef | null>`(
      select json_build_object(
        'id', ${stockMovements.id},
        'kind', ${stockMovements.kind},
        'itemName', ${inventoryItems.name},
        'quantity', abs(${stockMovements.quantity})
      )
      from ${stockMovements}
      inner join ${inventoryItems}
        on ${inventoryItems.workspaceId} = ${stockMovements.workspaceId}
        and ${inventoryItems.id} = ${stockMovements.itemId}
      where ${financialEntries.entryKind} = 'ALLOCATION'
        and ${stockMovements.workspaceId} = ${financialEntries.workspaceId}
        and ${stockMovements.financialEntryId} = ${financialEntries.id}
      limit 1
    )`,
    artifactCount: entryArtifactCountSql(),
    imported: entryImportedSql(),
    // The generated masking column: NULL for PLATFORM receipts, so the
    // principals join finds nothing and the operator stays unnamed.
    recorderPrincipalId: commands.tenantActorPrincipalId,
    recorderDisplayName: principals.displayName,
    recorderScope: commands.scope,
    assetShareMinor:
      assetId === undefined
        ? sql<string | null>`null`
        : sql<string | null>`(
            select sum(${financialPostings.amountMinor})::text from ${financialPostings}
            where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
              and ${financialPostings.financialEntryId} = ${financialEntries.id}
              and ${financialPostings.assetId} = ${assetId}
          )`,
    assetActivityId:
      assetId === undefined
        ? sql<string | null>`null`
        : sql<string | null>`${firstAssetLineSql(assetId, financialPostings.activityId)}`,
    assetActivityNumber:
      assetId === undefined
        ? sql<string | null>`null`
        : sql<string | null>`(
            select ${activities.activityNumber} from ${activities}
            where ${activities.workspaceId} = ${financialEntries.workspaceId}
              and ${activities.id} = ${firstAssetLineSql(assetId, financialPostings.activityId)}
          )`,
    assetWorkOrderId:
      assetId === undefined
        ? sql<string | null>`null`
        : sql<string | null>`${firstAssetLineSql(assetId, financialPostings.workOrderId)}`,
    assetWorkOrderNumber:
      assetId === undefined
        ? sql<number | null>`null`
        : sql<number | null>`(
            select ${workOrders.number} from ${workOrders}
            where ${workOrders.workspaceId} = ${financialEntries.workspaceId}
              and ${workOrders.id} = ${firstAssetLineSql(assetId, financialPostings.workOrderId)}
          )`,
    ...entryLinkColumns(),
  };
}

type EntryRow = typeof financialEntries.$inferSelect;
type StockMovementRef = NonNullable<FinancialEntryListItem["stockMovement"]>;
type CategoryRow = typeof categories.$inferSelect;

/** A row of `entryItemColumns` as the joins above leave it. */
interface EntryItemRow extends EntryLinkRow {
  id: string;
  entryNumber: string;
  direction: EntryRow["direction"];
  status: EntryRow["status"];
  categoryCode: string;
  categoryLabelFr: string;
  categoryLabelEn: string;
  categoryLayer: CategoryRow["profitabilityLayer"];
  evidencePolicy: CategoryRow["evidencePolicy"];
  amountMinor: bigint;
  currency: string;
  economicDate: string;
  postingPeriodCode: string | null;
  isLatePosting: boolean;
  branchId: string;
  description: string | null;
  vehicles: FinancialEntryListItem["vehicles"];
  counterpartyName: string | null;
  supplierId: string | null;
  paymentMethod: EntryRow["paymentMethod"];
  paymentReference: string | null;
  estimateStatus: EntryRow["estimateStatus"];
  postedAt: Date | null;
  rowVersion: number;
  reversesEntryId: string | null;
  entryKind: EntryRow["entryKind"];
  stockMovement: StockMovementRef | null;
  artifactCount: number;
  imported: boolean;
  recorderPrincipalId: string | null;
  recorderDisplayName: string | null;
  recorderScope: "WORKSPACE" | "PLATFORM";
  assetShareMinor: string | null;
  assetActivityId: string | null;
  assetActivityNumber: string | null;
  assetWorkOrderId: string | null;
  assetWorkOrderNumber: number | null;
}

function toEntryItem(row: EntryItemRow, withAsset: boolean): FinancialEntryListItem {
  return {
    id: row.id,
    entryNumber: row.entryNumber,
    direction: row.direction,
    status: row.status,
    category: {
      code: row.categoryCode,
      labelFr: row.categoryLabelFr,
      labelEn: row.categoryLabelEn,
      layer: row.categoryLayer,
    },
    amountMinor: serializeMinor(row.amountMinor),
    currency: row.currency,
    economicDate: row.economicDate,
    postingPeriodCode: row.postingPeriodCode ?? null,
    isLatePosting: row.isLatePosting,
    branchId: row.branchId,
    description: row.description,
    assetCodes: row.vehicles.map((vehicle) => vehicle.assetCode),
    vehicles: row.vehicles,
    counterpartyName: row.counterpartyName,
    supplierId: row.supplierId,
    paymentMethod: row.paymentMethod,
    estimateStatus: row.estimateStatus,
    postedAt: row.postedAt?.toISOString() ?? null,
    rowVersion: row.rowVersion,
    reversesEntryId: row.reversesEntryId,
    cancelledBy: null,
    cancels: null,
    recordedBy: toActor({
      principalId: row.recorderPrincipalId,
      displayName: row.recorderDisplayName,
      scope: row.recorderScope,
    }),
    evidence: {
      // An allocation moved no money and has no receipt to wait for (#758).
      state:
        row.entryKind === "ALLOCATION"
          ? "NOT_EXPECTED"
          : entryEvidenceState({
              policy: row.evidencePolicy,
              artifactCount: row.artifactCount,
              paymentMethod: row.paymentMethod,
              paymentReference: row.paymentReference,
              imported: row.imported,
            }),
      artifactCount: row.artifactCount,
    },
    assetShareMinor:
      withAsset && row.assetShareMinor !== null ? serializeMinor(BigInt(row.assetShareMinor)) : null,
    assetLinks: withAsset
      ? {
          activityId: row.assetActivityId,
          activityNumber: row.assetActivityNumber,
          workOrderId: row.assetWorkOrderId,
          workOrderNumber: row.assetWorkOrderNumber,
        }
      : null,
    links: toEntryLinks(row),
    ...(row.stockMovement === null ? {} : { stockMovement: row.stockMovement }),
  };
}

/**
 * What keeps a month from closing, over the whole company, because closing is:
 * entries to approve and receipts missing, by month. `readable*` is the part in
 * the caller's own branches. A waiting entry has no posting period yet, so its
 * own date says the month, as in the Dashboard's row about the month to close.
 */
export async function unfinishedByMonth(tx: TenantTx, auth: AuthContext, only?: string) {
  const month = sql<string>`to_char(${financialEntries.economicDate}, 'YYYY-MM')`;
  const waiting = eq(financialEntries.status, "SUBMITTED");
  const counted = (...conditions: SQL[]) => sql<number>`count(*) filter (where ${and(...conditions)})::integer`;
  const readable = readableEntrySql(auth);
  const bounds = only === undefined ? undefined : monthBounds(only);
  return tx
    .select({
      month,
      waiting: counted(waiting),
      receiptsMissing: counted(evidenceStillDueSql()),
      readableWaiting: counted(waiting, readable),
      readableReceiptsMissing: counted(evidenceStillDueSql(), readable),
    })
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.workspaceId, auth.workspaceId),
        ordinaryEntrySql(),
        or(waiting, evidenceStillDueSql()),
        bounds && and(gte(financialEntries.economicDate, bounds.from), lt(financialEntries.economicDate, bounds.to)),
      ),
    )
    .groupBy(month);
}

/** The tank size the litres go past: the rule of `exceedsTank`, over the rows already read. */
function tankBelow(
  litres: number | null,
  lines: readonly { assetId: string | null; tankLitres: number | null }[],
): number | null {
  const tankLitres = lines[0]?.tankLitres ?? null;
  const oneVehicle = lines.every((line) => line.assetId === lines[0]?.assetId);
  return litres !== null && tankLitres !== null && oneVehicle && litres > tankLitres ? tankLitres : null;
}

export function registerFinanceReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/entries", ...ENTRIES_GATE, branchScope: "per-record" },
    async ({ req, reply, auth, read }) => {
      try {
        const parsedQuery = listQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { view = "events", cursor, limit, sort: requestedSort, ...filters } = parsedQuery.data;
        const { assetId, periodCode } = filters;
        const sort = requestedSort ?? defaultEntrySort;
        const sortColumn = entrySortColumns[sort.field];

        const result = await read(async (tx) => {
          const decodedCursor = cursor
            ? decodeColumnCursor(cursor, sort, sortColumn)
            : undefined;
          if (cursor && !decodedCursor) {
            return { error: "VALIDATION_FAILED" };
          }

          const conditions = entryFilterConditions(
            auth,
            filters,
            // The vehicle's Money shows its parts from the store (#758).
            { withAllocations: true },
          );
          // One line per event (#427): a cancellation in its original's window
          // folds into the original's line. A WHERE condition, so the keyset
          // page size stays exact.
          if (view === "events") {
            conditions.push(not(foldedCancellationSql(auth, periodCode)));
          }

          if (decodedCursor) {
            conditions.push(
              afterKeyset(
                sortColumn,
                sort.direction,
                financialEntries.id,
                decodedCursor,
              ),
            );
          }

          const rows = await tx
            .select({
              ...entryItemColumns(assetId),
              postedAtKey: microsecondKey(financialEntries.postedAt),
              cancelledBy: cancelledBySql(auth),
              cancels: cancelsSql(auth),
            })
            .from(financialEntries)
            .innerJoin(
              categories,
              and(
                eq(categories.workspaceId, financialEntries.workspaceId),
                eq(categories.id, financialEntries.categoryId),
              ),
            )
            .leftJoin(
              postingPeriods,
              and(
                eq(postingPeriods.workspaceId, financialEntries.workspaceId),
                eq(postingPeriods.id, financialEntries.postingPeriodId),
              ),
            )
            .innerJoin(
              commands,
              and(
                eq(commands.workspaceId, financialEntries.workspaceId),
                eq(commands.id, financialEntries.createdByCommandId),
              ),
            )
            .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
            .where(and(...conditions))
            .orderBy(...keysetOrderBy(sortColumn, sort.direction, financialEntries.id))
            // One extra row is the has-next probe, never returned.
            .limit(limit + 1);

          return { rows };
        });

        if (result && "error" in result) {
          return reply.status(400).send({ error: { code: result.error } });
        }

        const { rows } = result || { rows: [] };
        const hasNextPage = rows.length > limit;
        const entries = rows.slice(0, limit).map((row) => ({
          ...toEntryItem(row, assetId !== undefined),
          // Folded when the cancellation is not a line of this list: the same
          // window as the original, in the events view.
          cancelledBy:
            row.cancelledBy === null
              ? null
              : toEntryCancellation(
                  row.cancelledBy,
                  view === "events" &&
                    (periodCode === undefined || row.cancelledBy.postingPeriodCode === periodCode),
                ),
          cancels: row.cancels,
        }));

        let nextCursor: string | null = null;
        if (hasNextPage && entries.length > 0) {
          // Encoded off the raw row: the mapped item has already lost the
          // bigint amount to its wire form and never carries the microsecond key.
          const lastRow = rows[entries.length - 1]!;
          nextCursor = encodeKeysetCursor(
            sort,
            entrySortValue(sort.field, lastRow),
            lastRow.id,
          );
        }

        return financialEntryListResponse.parse({ entries, nextCursor });
      } catch (error) {
        return sendReadFailure(req, reply, error, "finance entries list");
      }
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/entries/:entryId", ...ENTRIES_GATE, branchScope: "per-record" },
    async ({ req, reply, auth, read }) => {
      try {
        const parsedParams = z.object({ entryId: z.uuid() }).safeParse(req.params);
        if (!parsedParams.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { entryId } = parsedParams.data;

        const result = await read(async (tx) => {
          const [entry] = await tx
            .select({
              id: financialEntries.id,
              entryNumber: financialEntries.entryNumber,
              direction: financialEntries.direction,
              status: financialEntries.status,
              categoryId: financialEntries.categoryId,
              amountMinor: financialEntries.amountMinor,
              currency: financialEntries.currency,
              economicDate: financialEntries.economicDate,
              postingPeriodId: financialEntries.postingPeriodId,
              isLatePosting: financialEntries.isLatePosting,
              branchId: financialEntries.branchId,
              counterpartyName: financialEntries.counterpartyName,
              supplierId: financialEntries.partyId,
              settlementId: financialEntries.settlementId,
              description: financialEntries.description,
              paymentMethod: financialEntries.paymentMethod,
              paymentReference: financialEntries.paymentReference,
              sourceReference: financialEntries.sourceReference,
              estimateStatus: financialEntries.estimateStatus,
              litres: financialEntries.litres,
              rejectedReason: financialEntries.rejectedReason,
              reversesEntryId: financialEntries.reversesEntryId,
              reversalReasonCode: financialEntries.reversalReasonCode,
              reversalReasonText: financialEntries.reversalReasonText,
              postedAt: financialEntries.postedAt,
              rowVersion: financialEntries.rowVersion,
              createdByCommandId: financialEntries.createdByCommandId,
              ...entryLinkColumns(),
            })
            .from(financialEntries)
            .where(
              and(
                eq(financialEntries.workspaceId, auth.workspaceId),
                eq(financialEntries.id, entryId),
              ),
            );

          if (!entry || !(await canReadEntry(tx, auth, entry.id))) {
            return undefined;
          }

          const [category] = await tx
            .select({
              labelFr: categories.labelFr,
              labelEn: categories.labelEn,
              code: categories.code,
              layer: categories.profitabilityLayer,
              evidencePolicy: categories.evidencePolicy,
            })
            .from(categories)
            .where(
              and(
                eq(categories.workspaceId, auth.workspaceId),
                eq(categories.id, entry.categoryId),
              ),
            );

          let periodCode: string | null = null;
          if (entry.postingPeriodId) {
            const [period] = await tx
              .select({ periodCode: postingPeriods.periodCode })
              .from(postingPeriods)
              .where(eq(postingPeriods.id, entry.postingPeriodId));
            periodCode = period?.periodCode ?? null;
          }

          const postingsRows = await tx
            .select({
              lineNo: financialPostings.lineNo,
              amountMinor: financialPostings.amountMinor,
              assetId: financialPostings.assetId,
              assetCode: assets.assetCode,
              registrationNumber: assets.registrationNumber,
              tankLitres: assets.tankLitres,
              assetAttribution: financialPostings.assetAttribution,
              activityId: financialPostings.activityId,
              workOrderId: financialPostings.workOrderId,
              categoryId: financialPostings.categoryId,
              categoryLabelFr: categories.labelFr,
              categoryLabelEn: categories.labelEn,
              categoryCode: categories.code,
            })
            .from(financialPostings)
            .leftJoin(
              assets,
              and(
                eq(assets.workspaceId, financialPostings.workspaceId),
                eq(assets.id, financialPostings.assetId),
              ),
            )
            .leftJoin(
              categories,
              and(
                eq(categories.workspaceId, financialPostings.workspaceId),
                eq(categories.id, financialPostings.categoryId),
              ),
            )
            .where(eq(financialPostings.financialEntryId, entryId))
            .orderBy(asc(financialPostings.lineNo));

          // A new cost on a completed order is a late invoice (#82); the form asks why up front (#613).
          const lineWorkOrderIds = [
            ...new Set(postingsRows.flatMap((row) => (row.workOrderId === null ? [] : [row.workOrderId]))),
          ];
          const [completedWorkOrder] =
            lineWorkOrderIds.length === 0
              ? []
              : await tx
                  .select({ id: workOrders.id })
                  .from(workOrders)
                  .where(
                    and(
                      eq(workOrders.workspaceId, auth.workspaceId),
                      inArray(workOrders.id, lineWorkOrderIds),
                      eq(workOrders.status, "COMPLETED"),
                    ),
                  )
                  .limit(1);

          let reversedByEntryId: string | null = null;
          const [reversedByEntry] = await tx
            .select({ id: financialEntries.id })
            .from(financialEntries)
            // A link the caller could not open is no link: a driver's entry
            // reversed by Finance shows its status, not Finance's entry.
            .where(and(readableEntrySql(auth), eq(financialEntries.reversesEntryId, entryId)));
          if (reversedByEntry) {
            reversedByEntryId = reversedByEntry.id;
          }

          // The reason is about this entry, so it shows even where the
          // cancellation itself is out of the caller's reach.
          let cancellation: { reasonCode: CancellationReasonCode; reasonText: string | null } | null =
            entry.reversalReasonCode === null
              ? null
              : { reasonCode: entry.reversalReasonCode, reasonText: entry.reversalReasonText };
          if (entry.status === "REVERSED") {
            const [reversal] = await tx
              .select({
                reasonCode: financialEntries.reversalReasonCode,
                reasonText: financialEntries.reversalReasonText,
              })
              .from(financialEntries)
              .where(
                and(
                  eq(financialEntries.workspaceId, auth.workspaceId),
                  eq(financialEntries.reversesEntryId, entryId),
                ),
              );
            if (reversal?.reasonCode != null) {
              cancellation = { reasonCode: reversal.reasonCode, reasonText: reversal.reasonText };
            }
          }

          const evidenceFiles = await entryEvidenceFiles(tx, auth.workspaceId, entry);
          const [origin] = await tx
            .select({ imported: entryImportedSql() })
            .from(financialEntries)
            .where(and(eq(financialEntries.workspaceId, auth.workspaceId), eq(financialEntries.id, entryId)));
          const recorders = await commandActors(tx, auth.workspaceId, [entry.createdByCommandId]);
          const [directionDecides = false] = await directionDecidesEntries(tx, auth, [entry]);
          const [approver = null] = await entryApprovers(tx, auth.workspaceId, [entry]);
          const decisions = await lastEvents(tx, auth.workspaceId, "financial_entry", [entry.id], [
            "financial_entry.approved",
            "financial_entry.rejected",
          ]);
          const decision = decisions.get(entry.id);
          const refused = entry.status === "REJECTED";

          const [settlement = null] =
            entry.settlementId === null ? [] : await settlementStates(tx, auth, [entry.settlementId]);

          return {
            entry,
            settlement,
            directionDecides,
            approver,
            approval: refused ? undefined : decision,
            rejection:
              refused && decision !== undefined
                ? { ...decision, recordedAgain: await recordedAgainAfter(tx, auth, entry, decision.occurredAt) }
                : undefined,
            lateWorkOrderCost: completedWorkOrder !== undefined,
            category,
            periodCode,
            postings: postingsRows,
            reversedByEntryId,
            cancellation,
            evidenceFiles,
            imported: origin?.imported ?? false,
            recordedBy: recorders.get(entry.createdByCommandId),
          };
        });

        if (!result) {
          return reply.status(404).send({ error: { code: "REFERENCE_NOT_FOUND" } });
        }

        const {
          entry,
          settlement,
          category,
          periodCode,
          postings,
          reversedByEntryId,
          cancellation,
          evidenceFiles,
          imported,
          recordedBy,
          directionDecides,
          approver,
          approval,
          rejection,
          lateWorkOrderCost,
        } = result;

        const plates = new Map(
          postings.flatMap((p) => (p.assetCode === null ? [] : [[p.assetCode, p.registrationNumber] as const])),
        );
        const vehicles = [...plates]
          .map(([assetCode, registrationNumber]) => ({ assetCode, registrationNumber }))
          .sort((a, b) => (a.assetCode < b.assetCode ? -1 : 1));
        const mappedPostings = postings.map((p) => ({
          lineNo: p.lineNo,
          amountMinor: serializeMinor(p.amountMinor),
          assetId: p.assetId,
          assetCode: p.assetCode ?? null,
          assetAttribution: p.assetAttribution,
          activityId: p.activityId,
          workOrderId: p.workOrderId,
          category: {
            code: p.categoryCode,
            labelFr: p.categoryLabelFr,
            labelEn: p.categoryLabelEn,
          },
        }));

        const response = {
          id: entry.id,
          entryNumber: entry.entryNumber,
          direction: entry.direction,
          status: entry.status,
          category: {
            code: category?.code ?? entry.categoryId,
            labelFr: category?.labelFr ?? entry.categoryId,
            labelEn: category?.labelEn ?? entry.categoryId,
            layer: category?.layer ?? null,
          },
          amountMinor: serializeMinor(entry.amountMinor),
          currency: entry.currency,
          economicDate: entry.economicDate,
          postingPeriodCode: periodCode ?? null,
          isLatePosting: entry.isLatePosting,
          branchId: entry.branchId,
          counterpartyName: entry.counterpartyName,
          supplierId: entry.supplierId,
          paymentMethod: entry.paymentMethod,
          estimateStatus: entry.estimateStatus,
          postedAt: entry.postedAt?.toISOString() ?? null,
          rowVersion: entry.rowVersion,
          description: entry.description,
          assetCodes: vehicles.map((vehicle) => vehicle.assetCode),
          vehicles,
          paymentReference: entry.paymentReference,
          sourceReference: entry.sourceReference,
          rejectedReason: entry.rejectedReason,
          reversesEntryId: entry.reversesEntryId,
          reversedByEntryId,
          cancellation,
          postings: mappedPostings,
          recordedBy: recordedBy ?? { principalId: null, displayName: null, scope: "WORKSPACE" },
          evidence: {
            state: entryEvidenceState({
              policy: category?.evidencePolicy ?? "RECEIPT_EXPECTED",
              artifactCount: evidenceFiles.length,
              paymentMethod: entry.paymentMethod,
              paymentReference: entry.paymentReference,
              imported,
            }),
            artifactCount: evidenceFiles.length,
          },
          assetShareMinor: null,
          assetLinks: null,
          links: toEntryLinks(entry),
          evidenceFiles,
          directionDecides,
          approver,
          approval: approval === undefined ? null : { by: approval.actor, at: approval.occurredAt.toISOString() },
          rejection:
            rejection === undefined
              ? null
              : {
                  by: rejection.actor,
                  at: rejection.occurredAt.toISOString(),
                  recordedAgain: rejection.recordedAgain,
                },
          lateWorkOrderCost,
          settlement,
          litres: entry.litres,
          litresAboveTank: tankBelow(entry.litres, postings),
        };

        return financialEntryDetail.parse(response);
      } catch (error) {
        return sendReadFailure(req, reply, error, "finance entry detail");
      }
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/approvals", ...LEDGER_GATE, branchScope: "per-record" },
    async ({ req, reply, auth, read }) => {
      try {
        const parsedQuery = approvalsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { branchId, cursor, limit } = parsedQuery.data;
        const sort = parsedQuery.data.sort ?? defaultApprovalSort;
        const sortColumn = approvalSortColumns[sort.field];

        const result = await read(async (tx) => {
          const decodedCursor = cursor
            ? decodeColumnCursor(cursor, sort, sortColumn)
            : undefined;
          if (cursor && !decodedCursor) {
            return { error: "VALIDATION_FAILED" as const };
          }

          // Shared with the dashboard's pendingApprovals count — one definition
          // of the queue, so the two can never disagree on screen. The same
          // `branchId` the dashboard card carries narrows it here too.
          const conditions = pendingApprovalConditions(auth, branchId);

          // Counts the queue, not the page: the cursor never reaches this. Under
          // a branch filter it counts that branch, so `total` always describes
          // exactly the rows the caller asked for.
          const [countResult] = await tx
            .select({ count: sql<number>`count(*)::integer` })
            .from(financialEntries)
            .where(and(...conditions));
          const total = countResult?.count ?? 0;

          // What the filter is hiding — zero when there is no filter.
          const outsideBranchCount = await countPendingOutsideBranch(
            tx,
            auth,
            branchId,
          );

          const pageConditions = decodedCursor
            ? [
                ...conditions,
                afterKeyset(
                  sortColumn,
                  sort.direction,
                  financialEntries.id,
                  decodedCursor,
                ),
              ]
            : conditions;

          const rows = await tx
            .select({
              ...entryItemColumns(undefined),
              submittedByPrincipalId: commands.initiatedByPrincipalId,
              submittedAt: financialEntries.createdAt,
              submittedAtKey: microsecondKey(financialEntries.createdAt),
            })
            .from(financialEntries)
            .innerJoin(
              categories,
              and(
                eq(categories.workspaceId, financialEntries.workspaceId),
                eq(categories.id, financialEntries.categoryId),
              ),
            )
            .leftJoin(
              postingPeriods,
              and(
                eq(postingPeriods.workspaceId, financialEntries.workspaceId),
                eq(postingPeriods.id, financialEntries.postingPeriodId),
              ),
            )
            .innerJoin(
              commands,
              and(
                eq(commands.workspaceId, financialEntries.workspaceId),
                eq(commands.id, financialEntries.createdByCommandId),
              ),
            )
            .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
            .where(and(...pageConditions))
            .orderBy(...keysetOrderBy(sortColumn, sort.direction, financialEntries.id))
            // One extra row is the has-next probe, never returned.
            .limit(limit + 1);

          const directionDecides = await directionDecidesEntries(tx, auth, rows);

          return { rows, total, outsideBranchCount, directionDecides };
        });

        if (result && "error" in result) {
          return reply.status(400).send({ error: { code: result.error } });
        }

        const { rows, total, outsideBranchCount, directionDecides } = result || {
          rows: [],
          total: 0,
          outsideBranchCount: 0,
          directionDecides: [],
        };
        const hasNextPage = rows.length > limit;
        const pageRows = rows.slice(0, limit);

        const entries = pageRows.map((row, index) => ({
          ...toEntryItem(row, false),
          submittedByPrincipalId: row.submittedByPrincipalId,
          submittedAt: row.submittedAt.toISOString(),
          directionDecides: directionDecides[index] ?? false,
        }));

        let nextCursor: string | null = null;
        if (hasNextPage && pageRows.length > 0) {
          const lastRow = pageRows[pageRows.length - 1]!;
          nextCursor = encodeKeysetCursor(
            sort,
            approvalSortValue(sort.field, lastRow),
            lastRow.id,
          );
        }

        return pendingApprovalsResponse.parse({
          entries,
          nextCursor,
          total,
          outsideBranchCount,
        });
      } catch (error) {
        return sendReadFailure(req, reply, error, "finance approvals");
      }
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/periods", ...LEDGER_GATE, branchScope: "workspace" },
    async ({ req, reply, auth, read }) => {
      try {
        const result = await read(async (tx) => {
          const rows = await tx
            .select({
              id: postingPeriods.id,
              periodCode: postingPeriods.periodCode,
              status: postingPeriods.status,
              lockedAt: postingPeriods.lockedAt,
              rowVersion: postingPeriods.rowVersion,
              entryCount: eventCountSql,
            })
            .from(postingPeriods)
            .leftJoin(
              financialEntries,
              and(
                eq(financialEntries.workspaceId, postingPeriods.workspaceId),
                eq(financialEntries.postingPeriodId, postingPeriods.id),
                inArray(financialEntries.status, [...ledgerEntryStatuses]),
                // The month's entries are the money that moved in it (#758).
                ordinaryEntrySql(),
              ),
            )
            .where(eq(postingPeriods.workspaceId, auth.workspaceId))
            .groupBy(postingPeriods.id, postingPeriods.periodCode, postingPeriods.status, postingPeriods.lockedAt, postingPeriods.rowVersion)
            .orderBy(desc(postingPeriods.periodCode));

          const unfinished = await unfinishedByMonth(tx, auth);

          const current = currentPeriodCode(new Date(), await workspaceTimezone(tx, auth.workspaceId));
          return { rows, unfinished: new Map(unfinished.map((row) => [row.month, row])), current };
        });
        const { rows, unfinished, current } = result;

        const periods = rows.map((row) => ({
          periodCode: row.periodCode,
          status: row.status,
          lockedAt: row.lockedAt?.toISOString() ?? null,
          entryCount: row.entryCount,
          waitingCount: unfinished.get(row.periodCode)?.waiting ?? 0,
          receiptsMissingCount: unfinished.get(row.periodCode)?.receiptsMissing ?? 0,
          rowVersion: row.rowVersion,
        }));

        return periodsResponse.parse({ periods, currentPeriodCode: current });
      } catch (error) {
        req.log.error({ err: error }, "finance periods read failed");
        return reply.status(500).send({ error: { code: "READ_FAILED" } });
      }
    },
  );
}
