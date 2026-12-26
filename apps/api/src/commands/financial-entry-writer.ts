import {
  FUEL_CATEGORY_CODE,
  STOCK_ONLY_CATEGORY_CODES,
  type CommandEnvelope,
  type CommandOrigin,
  type CommandWarningCode,
} from "@routiq/contracts";
import { entryEvidenceState } from "@routiq/domain";
import { and, eq, inArray } from "drizzle-orm";
import {
  activities,
  assets,
  categories,
  financialEntries,
  financialPostings,
  persons,
  workOrders,
} from "../db/schema.js";
import type { ApprovalDecision } from "./approvals.js";
import { resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  CommandError,
  type CommandContext,
  type Tx,
} from "./dispatcher.js";
import { guardImportedEntry } from "./imported-entry.js";
import { nextEntryNumber } from "./numbering.js";
import { assertOwnTrip } from "./own-records.js";
import { isImported, resolvePostingPeriod } from "./periods.js";

export interface FinancialEntryPostingWriteRequest {
  assetId?: string | undefined;
  activityId?: string | undefined;
  workOrderId?: string | undefined;
  personId?: string | undefined;
  amountMinor: number;
  assetAttribution: "DIRECT" | "ALLOCATED";
  activityAttribution?: "DIRECT" | "ALLOCATED" | undefined;
}

export interface FinancialEntryWriteRequest {
  entryId: string;
  direction: "EXPENSE" | "REVENUE";
  categoryKind: "EXPENSE_CATEGORY" | "REVENUE_CATEGORY";
  categoryRefType: "expenseCategory" | "revenueCategory";
  branchCode: string;
  categoryCode: string;
  economicDate: string;
  counterpartyName?: string | undefined;
  /**
   * The supplier from the list (record-expense v2, ADR-0016). The caller has
   * checked it and put its name in `counterpartyName`.
   */
  partyId?: string | undefined;
  description?: string | undefined;
  amountMinor: number;
  currency: string;
  /** ON_ACCOUNT: no money left the company yet, so the entry names a settlement (ADR-0019). */
  paymentMethod: "CASH" | "MOMO" | "OM" | "BANK" | "OTHER" | "ON_ACCOUNT";
  settlementId?: string | undefined;
  paymentReference?: string | undefined;
  sourceReference?: string | undefined;
  estimateStatus: "ACTUAL" | "ESTIMATED";
  /** Litres of a fuel expense (#766); refused on anything else. */
  litres?: number | undefined;
  postings: FinancialEntryPostingWriteRequest[];
}

export interface FinancialEntryWriteResult {
  entryId: string;
  entryNumber: string;
  status: "POSTED" | "SUBMITTED";
  warnings: CommandWarningCode[];
}

const TERMINAL_ASSET_STATUSES = new Set(["SOLD", "RETIRED", "WRITTEN_OFF"]);

/**
 * The work-order states that take new cost: APPROVED (the work in progress),
 * and COMPLETED for the invoice that arrives after the close (#82). SUBMITTED
 * spend is not yet authorized, COMPLETION_SUBMITTED is being signed off on the
 * cost it declared, and REJECTED and CANCELLED work never happened.
 */
const WORK_ORDER_COST_STATUSES = new Set(["APPROVED", "COMPLETED"]);

const REVIEW_FIRST: ApprovalDecision = { outcome: "APPROVAL_REQUIRED", ruleId: null };

/** What an entry says, apart from where it is booked: the part an edit may change. */
export type FinancialEntryFacts = Omit<FinancialEntryWriteRequest, "entryId" | "branchCode" | "partyId" | "settlementId">;

export type EntryCategory = Pick<typeof categories.$inferSelect, "id" | "evidencePolicy">;

export interface EntryReferences {
  /** The category the entry is booked to. */
  category: EntryCategory;
  /**
   * A line names a COMPLETED work order: the invoice that came after the
   * close (#82). Such an entry always waits for review, whatever its amount.
   */
  lateWorkOrderCost: boolean;
  /**
   * More litres than the vehicle's tank holds (#766). Such an entry is saved
   * and waits for review, whatever its amount.
   */
  litresAboveTank: boolean;
}

/** §3.4: the lines sum exactly to the entry. The database checks it again at commit (0031). */
export function assertPostingsBalance(
  facts: Pick<FinancialEntryFacts, "amountMinor" | "postings">,
): void {
  const postingTotal = facts.postings.reduce(
    (sum, posting) => sum + BigInt(posting.amountMinor),
    0n,
  );
  if (postingTotal !== BigInt(facts.amountMinor)) {
    throw new CommandError(422, "POSTINGS_SUM_MISMATCH", {
      entryAmountMinor: facts.amountMinor,
      postingsAmountMinor: Number(postingTotal),
    });
  }
}

export async function writeFinancialEntry(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  request: FinancialEntryWriteRequest,
  approval: ApprovalDecision,
  source: "manual" | "stock-receipt" = "manual",
): Promise<FinancialEntryWriteResult> {
  assertPostingsBalance(request);

  const { branch, warnings: branchWarnings } = await resolveTargetBranch(
    tx,
    ctx,
    envelope,
    request.branchCode,
  );
  const { category, lateWorkOrderCost, litresAboveTank } = await resolveEntryReferences(
    tx,
    ctx,
    request,
    envelope.origin,
    source,
  );
  if (envelope.origin === "CSV_IMPORT") await guardImportedEntry(tx, ctx, envelope.commandId, request);
  // record-expense asks for review already (`requiresReview`); this holds for
  // every other caller, so no path posts a late repair invoice (#82) or an
  // impossible fill-up (#766) unseen.
  const decision = lateWorkOrderCost || litresAboveTank ? REVIEW_FIRST : approval;

  const entryNumber = await nextEntryNumber(
    tx,
    ctx,
    branch,
    request.economicDate,
  );
  const warnings: CommandWarningCode[] = [...branchWarnings];

  const posting = await resolvePostingOrDefer(tx, ctx, envelope, request.economicDate, decision);
  const { isPosted, period } = posting;
  warnings.push(...posting.warnings);
  if (
    evidenceMissing(category, request, envelope.sourceArtifactIds.length, await isImported(tx, ctx, envelope.commandId))
  ) {
    warnings.push("EVIDENCE_MISSING");
  }
  if (litresAboveTank) warnings.push("LITRES_ABOVE_TANK");
  if (period?.isLatePosting === true) warnings.push("LATE_POSTING");

  const status = isPosted ? "POSTED" : "SUBMITTED";
  const createdAt = new Date();
  const postedAt = isPosted ? createdAt : undefined;
  await tx.insert(financialEntries).values({
    id: request.entryId,
    workspaceId: ctx.workspaceId,
    entryNumber,
    direction: request.direction,
    categoryId: category.id,
    economicDate: request.economicDate,
    postingPeriodId: period?.periodId ?? null,
    isLatePosting: period?.isLatePosting ?? false,
    branchId: branch.id,
    ...(request.counterpartyName === undefined
      ? {}
      : { counterpartyName: request.counterpartyName }),
    ...(request.partyId === undefined ? {} : { partyId: request.partyId }),
    ...(request.settlementId === undefined ? {} : { settlementId: request.settlementId }),
    ...(request.description === undefined
      ? {}
      : { description: request.description }),
    amountMinor: BigInt(request.amountMinor),
    currency: request.currency,
    paymentMethod: request.paymentMethod,
    ...(request.paymentReference === undefined
      ? {}
      : { paymentReference: request.paymentReference }),
    ...(request.sourceReference === undefined
      ? {}
      : { sourceReference: request.sourceReference }),
    estimateStatus: request.estimateStatus,
    ...(request.litres === undefined ? {} : { litres: request.litres }),
    status,
    ...(postedAt === undefined ? {} : { postedAt }),
    createdByCommandId: envelope.commandId,
    createdAt,
  });

  const postingRows = postingRowsFor(ctx, envelope, {
    entryId: request.entryId,
    facts: request,
    categoryId: category.id,
    branchId: branch.id,
    postingPeriodId: period?.periodId ?? null,
    createdAt,
  });
  await tx.insert(financialPostings).values(postingRows);

  await appendAuditEvent(tx, ctx, envelope, {
    eventType: isPosted
      ? "financial_entry.posted"
      : "financial_entry.submitted",
    entityType: "financial_entry",
    entityId: request.entryId,
    afterState: {
      id: request.entryId,
      workspaceId: ctx.workspaceId,
      entryNumber,
      direction: request.direction,
      categoryId: category.id,
      economicDate: request.economicDate,
      postingPeriodId: period?.periodId ?? null,
      isLatePosting: period?.isLatePosting ?? false,
      branchId: branch.id,
      counterpartyName: request.counterpartyName ?? null,
      partyId: request.partyId ?? null,
      settlementId: request.settlementId ?? null,
      description: request.description ?? null,
      amountMinor: request.amountMinor,
      currency: request.currency,
      paymentMethod: request.paymentMethod,
      paymentReference: request.paymentReference ?? null,
      sourceReference: request.sourceReference ?? null,
      estimateStatus: request.estimateStatus,
      litres: request.litres ?? null,
      status,
      rejectedReason: null,
      reversesEntryId: null,
      postedAt: postedAt?.toISOString() ?? null,
      rowVersion: 1,
      createdByCommandId: envelope.commandId,
      createdAt: createdAt.toISOString(),
      postings: auditPostings(postingRows),
    },
    changedFields: [
      "id",
      "workspaceId",
      "entryNumber",
      "direction",
      "categoryId",
      "economicDate",
      "postingPeriodId",
      "isLatePosting",
      "branchId",
      "counterpartyName",
      "partyId",
      "settlementId",
      "description",
      "amountMinor",
      "currency",
      "paymentMethod",
      "paymentReference",
      "sourceReference",
      "estimateStatus",
      "litres",
      "status",
      "rejectedReason",
      "reversesEntryId",
      "postedAt",
      "rowVersion",
      "createdByCommandId",
      "createdAt",
      "postings",
    ],
  });

  return {
    entryId: request.entryId,
    entryNumber,
    status,
    warnings,
  };
}

/**
 * Every reference the entry's facts name, checked the same way whether the
 * entry is being recorded or its author is editing it while it waits: the
 * category of the right kind, and each line's vehicle, trip, work order and
 * person. Returns the category the entry is booked to, and the two facts that
 * hold an entry back for review: a late cost on a closed work order, and more
 * litres than the tank holds.
 */
export async function resolveEntryReferences(
  tx: Tx,
  ctx: CommandContext,
  request: Pick<
    FinancialEntryFacts,
    | "direction"
    | "categoryCode"
    | "categoryKind"
    | "categoryRefType"
    | "postings"
    | "description"
    | "litres"
  >,
  origin: CommandOrigin,
  source: "manual" | "stock-receipt" | { previousCategoryCode: string },
): Promise<EntryReferences> {
  let lateWorkOrderCost = false;
  const categoryMatches = await tx
    .select({
      id: categories.id,
      kind: categories.kind,
      evidencePolicy: categories.evidencePolicy,
    })
    .from(categories)
    .where(
      and(
        eq(categories.workspaceId, ctx.workspaceId),
        eq(categories.code, request.categoryCode),
        eq(categories.active, true),
      ),
    );
  const category = categoryMatches.find(
    (candidate) => candidate.kind === request.categoryKind,
  );
  if (!category) {
    if (categoryMatches.length > 0) {
      throw new CommandError(422, "CATEGORY_KIND_MISMATCH", {
        categoryCode: request.categoryCode,
        expectedKind: request.categoryKind,
      });
    }
    throw new CommandError(422, "REFERENCE_NOT_FOUND", {
      referenceType: request.categoryRefType,
      referenceCode: request.categoryCode,
    });
  }

  if (request.direction === "EXPENSE" && source !== "stock-receipt") {
    const previous = typeof source === "object" ? source.previousCategoryCode : undefined;
    if (
      previous !== request.categoryCode &&
      (STOCK_ONLY_CATEGORY_CODES.includes(request.categoryCode) ||
        (previous !== undefined && STOCK_ONLY_CATEGORY_CODES.includes(previous)))
    ) {
      throw new CommandError(422, "VALIDATION_FAILED", {
        issues: [{ code: "custom", path: ["categoryCode"] }],
      });
    }
  }

  if (
    request.litres !== undefined &&
    (request.direction !== "EXPENSE" || request.categoryCode !== FUEL_CATEGORY_CODE)
  ) {
    throw new CommandError(422, "VALIDATION_FAILED", {
      issues: [{ code: "custom", path: ["litres"] }],
    });
  }

  const requestedAssetIds = [
    ...new Set(
      request.postings.flatMap((posting) =>
        posting.assetId === undefined ? [] : [posting.assetId],
      ),
    ),
  ];
  if (requestedAssetIds.length > 0) {
    const assetRows = await tx
      .select({
        id: assets.id,
        branchId: assets.branchId,
        lifecycleStatus: assets.lifecycleStatus,
      })
      .from(assets)
      .where(
        and(
          eq(assets.workspaceId, ctx.workspaceId),
          inArray(assets.id, requestedAssetIds),
        ),
      );
    const assetsById = new Map(assetRows.map((asset) => [asset.id, asset]));
    const missing = requestedAssetIds.filter(
      (assetId) => !assetsById.has(assetId),
    );
    if (missing.length > 0) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "asset",
        missing,
      });
    }
    const terminal = assetRows.find((asset) =>
      TERMINAL_ASSET_STATUSES.has(asset.lifecycleStatus),
    );
    if (terminal) {
      throw new CommandError(409, "ASSET_NOT_OPERATIONAL", {
        assetId: terminal.id,
        lifecycleStatus: terminal.lifecycleStatus,
      });
    }
  }

  const requestedActivityIds = [
    ...new Set(
      request.postings.flatMap((posting) =>
        posting.activityId === undefined ? [] : [posting.activityId],
      ),
    ),
  ];
  if (requestedActivityIds.length > 0) {
    const activityRows = await tx
      .select({ id: activities.id })
      .from(activities)
      .where(
        and(
          eq(activities.workspaceId, ctx.workspaceId),
          inArray(activities.id, requestedActivityIds),
        ),
      );
    const activityIds = new Set(activityRows.map((activity) => activity.id));
    const missing = requestedActivityIds.filter(
      (activityId) => !activityIds.has(activityId),
    );
    if (missing.length > 0) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "activity",
        missing,
      });
    }
    // A driver puts money on their own trips only (#592).
    for (const activityId of requestedActivityIds) {
      await assertOwnTrip(tx, ctx, ["DRIVER"], { id: activityId }, origin);
    }
  }

  const requestedWorkOrderIds = [
    ...new Set(
      request.postings.flatMap((posting) =>
        posting.workOrderId === undefined ? [] : [posting.workOrderId],
      ),
    ),
  ];
  if (requestedWorkOrderIds.length > 0) {
    if (request.direction === "REVENUE") {
      throw new CommandError(422, "WORK_ORDER_COST_ONLY", {
        workOrderId: requestedWorkOrderIds[0],
      });
    }
    const workOrderRows = await tx
      .select({
        id: workOrders.id,
        status: workOrders.status,
        assetId: workOrders.assetId,
        branchId: assets.branchId,
      })
      .from(workOrders)
      .innerJoin(
        assets,
        and(eq(assets.workspaceId, workOrders.workspaceId), eq(assets.id, workOrders.assetId)),
      )
      .where(
        and(
          eq(workOrders.workspaceId, ctx.workspaceId),
          inArray(workOrders.id, requestedWorkOrderIds),
        ),
      );
    const workOrdersById = new Map(workOrderRows.map((row) => [row.id, row]));
    const missing = requestedWorkOrderIds.filter(
      (workOrderId) => !workOrdersById.has(workOrderId),
    );
    if (missing.length > 0) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "workOrder",
        missing,
      });
    }
    // Branch scope reads through the order's asset (#47 finding 3): with the
    // posting's assetId omitted, nothing else would stop a member from putting
    // spend on another branch's repair. Same refusal as the pipeline's own
    // branch check, so an out-of-scope order is indistinguishable from an
    // out-of-scope asset.
    if (ctx.branchScope !== "ALL") {
      const scope = ctx.branchScope;
      const outside = workOrderRows.find((row) => !scope.includes(row.branchId));
      if (outside) {
        throw new CommandError(403, "ROLE_FORBIDDEN", {
          referenceType: "workOrder",
          workOrderId: outside.id,
        });
      }
    }
    for (const posting of request.postings) {
      if (posting.workOrderId === undefined || posting.assetId === undefined) continue;
      const workOrder = workOrdersById.get(posting.workOrderId)!;
      if (workOrder.assetId !== posting.assetId) {
        throw new CommandError(422, "WORK_ORDER_ASSET_MISMATCH", {
          workOrderId: workOrder.id,
          workOrderAssetId: workOrder.assetId,
          assetId: posting.assetId,
        });
      }
    }
    // Costs attach to APPROVED work (#28), and to COMPLETED work for the
    // invoice that arrives after the close (#82). Reversals do not come
    // through here — they copy the original attribution and are always allowed.
    const notOpen = workOrderRows.find((row) => !WORK_ORDER_COST_STATUSES.has(row.status));
    if (notOpen) {
      throw new CommandError(409, "WORK_ORDER_NOT_OPEN", {
        workOrderId: notOpen.id,
        status: notOpen.status,
      });
    }
    const closed = workOrderRows.find((row) => row.status === "COMPLETED");
    if (closed) {
      // The close settled what the order knew of its cost; a cost arriving
      // after it says why, and the entry's description carries that reason.
      if ((request.description?.trim() ?? "") === "") {
        throw new CommandError(422, "LATE_COST_REASON_REQUIRED", { workOrderId: closed.id });
      }
      lateWorkOrderCost = true;
    }
  }

  const requestedPersonIds = [
    ...new Set(
      request.postings.flatMap((posting) =>
        posting.personId === undefined ? [] : [posting.personId],
      ),
    ),
  ];
  if (requestedPersonIds.length > 0) {
    const personRows = await tx
      .select({ id: persons.id })
      .from(persons)
      .where(
        and(
          eq(persons.workspaceId, ctx.workspaceId),
          inArray(persons.id, requestedPersonIds),
        ),
      );
    const personIds = new Set(personRows.map((person) => person.id));
    const missing = requestedPersonIds.filter(
      (personId) => !personIds.has(personId),
    );
    if (missing.length > 0) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "person",
        missing,
      });
    }
  }

  return {
    category,
    lateWorkOrderCost,
    litresAboveTank: await exceedsTank(tx, ctx, request),
  };
}

/**
 * Whether the entry says more litres than its vehicle's tank holds (#766).
 * Known only when every line names the same one vehicle and that vehicle has a
 * tank size: litres shared by several vehicles, or put on none, prove nothing.
 */
export async function exceedsTank(
  tx: Tx,
  ctx: CommandContext,
  facts: Pick<FinancialEntryFacts, "litres" | "postings">,
): Promise<boolean> {
  if (facts.litres === undefined) return false;
  const [assetId, ...others] = new Set(facts.postings.map((posting) => posting.assetId));
  if (assetId === undefined || others.length > 0) return false;
  const [asset] = await tx
    .select({ tankLitres: assets.tankLitres })
    .from(assets)
    .where(and(eq(assets.workspaceId, ctx.workspaceId), eq(assets.id, assetId)));
  return asset?.tankLitres != null && facts.litres > asset.tankLitres;
}

/**
 * Whether any line names a COMPLETED work order, for the approval context of
 * a command, which runs before the references are resolved. The writer decides
 * the same again from the rows it reads; this lets the receipt say
 * APPROVAL_REQUIRED too.
 */
export async function namesCompletedWorkOrder(
  tx: Tx,
  ctx: CommandContext,
  postings: readonly { workOrderId?: string | undefined }[],
): Promise<boolean> {
  const ids = [
    ...new Set(
      postings.flatMap((posting) =>
        posting.workOrderId === undefined ? [] : [posting.workOrderId],
      ),
    ),
  ];
  if (ids.length === 0) return false;
  const rows = await tx
    .select({ id: workOrders.id })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.workspaceId, ctx.workspaceId),
        inArray(workOrders.id, ids),
        eq(workOrders.status, "COMPLETED"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export interface PostingDecision {
  isPosted: boolean;
  period: Awaited<ReturnType<typeof resolvePostingPeriod>> | undefined;
  warnings: CommandWarningCode[];
}

/** An auto-approved entry takes its posting period now; a locked one defers it to SUBMITTED. */
export async function resolvePostingOrDefer(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  economicDate: string,
  approval: ApprovalDecision,
  recordedByCommandId = envelope.commandId,
): Promise<PostingDecision> {
  if (approval.outcome !== "AUTO_APPROVED") {
    return { isPosted: false, period: undefined, warnings: [] };
  }
  try {
    const period = await resolvePostingPeriod(tx, ctx, economicDate, envelope.commandId, recordedByCommandId);
    return { isPosted: true, period, warnings: [] };
  } catch (error) {
    // §4.3 scopes period lock to financial rows; operational records are
    // governed by activity close. A composite sheet binds both into one
    // transaction, so throwing here would destroy the legs, readings and
    // segments sharing it — the exact opposite of §6's "the server doesn't get
    // to reject reality". Degrade this entry to SUBMITTED instead and let
    // approve-entry resolve the period later, which is where it belongs.
    // Strictly more conservative than posting: SUBMITTED never counts in
    // default reports (§3.4 inv. 9).
    if (!(error instanceof CommandError) || error.code !== "PERIOD_LOCKED") throw error;
    return { isPosted: false, period: undefined, warnings: ["POSTING_DEFERRED_PERIOD_LOCKED"] };
  }
}

/**
 * The same predicate the reads use for the entry's evidence state, so the
 * warning at capture and the badge on the list can never disagree.
 */
export function evidenceMissing(
  category: EntryCategory,
  facts: Pick<FinancialEntryFacts, "paymentMethod" | "paymentReference">,
  artifactCount: number,
  imported: boolean,
): boolean {
  return (
    entryEvidenceState({
      policy: category.evidencePolicy,
      artifactCount,
      paymentMethod: facts.paymentMethod,
      paymentReference: facts.paymentReference,
      imported,
    }) === "NOT_SUPPLIED"
  );
}

/** One row per line, numbered from 1, stamped with the command that wrote them. */
export function postingRowsFor(
  ctx: CommandContext,
  envelope: CommandEnvelope,
  entry: {
    entryId: string;
    facts: Pick<FinancialEntryFacts, "direction" | "economicDate" | "postings">;
    categoryId: string;
    branchId: string;
    postingPeriodId: string | null;
    createdAt: Date;
  },
) {
  return entry.facts.postings.map((posting, index) => ({
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    financialEntryId: entry.entryId,
    lineNo: index + 1,
    economicDate: entry.facts.economicDate,
    postingPeriodId: entry.postingPeriodId,
    direction: entry.facts.direction,
    categoryId: entry.categoryId,
    branchId: entry.branchId,
    ...(posting.assetId === undefined ? {} : { assetId: posting.assetId }),
    ...(posting.activityId === undefined
      ? {}
      : { activityId: posting.activityId }),
    ...(posting.workOrderId === undefined
      ? {}
      : { workOrderId: posting.workOrderId }),
    ...(posting.personId === undefined ? {} : { personId: posting.personId }),
    amountMinor: BigInt(posting.amountMinor),
    assetAttribution: posting.assetAttribution,
    activityAttribution: posting.activityAttribution ?? "DIRECT",
    createdByCommandId: envelope.commandId,
    createdAt: entry.createdAt,
  }));
}

/** Posting rows as the audit trail stores them: JSON-safe, nulls explicit. */
export function auditPostings(rows: ReturnType<typeof postingRowsFor>) {
  return rows.map((posting) => ({
    ...posting,
    assetId: posting.assetId ?? null,
    amountMinor: Number(posting.amountMinor),
    createdAt: posting.createdAt.toISOString(),
  }));
}
