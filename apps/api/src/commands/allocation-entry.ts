import type { CommandEnvelope, CommandWarningCode } from "@routiq/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { categories, financialEntries, financialPostings } from "../db/schema.js";
import { appendAuditEvent, CommandError, type CommandContext, type Tx } from "./dispatcher.js";
import { nextEntryNumber } from "./numbering.js";
import { resolvePostingPeriod } from "./periods.js";

/** One signed line of an allocation entry, in its own category. */
export interface AllocationLine {
  categoryCode: string;
  amountMinor: bigint;
  assetId?: string | undefined;
  workOrderId?: string | undefined;
}

export interface AllocationEntryRequest {
  entryId: string;
  branch: { id: string; code: string };
  economicDate: string;
  /** What Money reads without the movement beside it: the part and the quantity. */
  description: string;
  /** At least two lines that sum to exactly 0. The first line's category is the entry's. */
  lines: readonly AllocationLine[];
}

export interface AllocationEntryResult {
  entryId: string;
  entryNumber: string;
  warnings: CommandWarningCode[];
}

/**
 * Writes an allocation entry (docs/specs/stock.md, "The allocation entry"): a
 * cost that moves between where it sits, never money that moves. Amount 0,
 * `entry_kind = 'ALLOCATION'`, EXPENSE, payment OTHER, POSTED at once (the
 * decision was the receipt's or the count's), an entry number from the
 * branch's counter like any entry, and postings that each carry their own
 * category: the one place an entry's lines are not copies of it.
 *
 * Period lock as for an expense (`resolvePostingPeriod`): a date in a locked
 * month posts to the open current month as a late posting; a locked current
 * month refuses the command with PERIOD_LOCKED. Unlike an ordinary entry it is
 * never deferred to SUBMITTED: an allocation waits for no one, so a fact that
 * cannot post now is refused and its movement rolls back with it.
 *
 * A movement worth 0 calls nothing here: it writes no entry at all.
 */
export async function writeAllocationEntry(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  request: AllocationEntryRequest,
): Promise<AllocationEntryResult> {
  const [first] = request.lines;
  const total = request.lines.reduce((sum, line) => sum + line.amountMinor, 0n);
  if (first === undefined || request.lines.length < 2 || total !== 0n) {
    throw new Error("an allocation entry needs two or more lines summing to 0");
  }
  if (request.lines.some((line) => line.amountMinor === 0n)) {
    throw new Error("an allocation line is never 0: a movement worth 0 writes no entry");
  }

  // The category by code whatever its active flag: deactivating PARTS in the
  // settings hides it from the forms, it does not stop the store's arithmetic.
  const codes = [...new Set(request.lines.map((line) => line.categoryCode))];
  const rows = await tx
    .select({ id: categories.id, code: categories.code })
    .from(categories)
    .where(
      and(
        eq(categories.workspaceId, ctx.workspaceId),
        eq(categories.kind, "EXPENSE_CATEGORY"),
        inArray(categories.code, codes),
      ),
    );
  const idByCode = new Map(rows.map((row) => [row.code, row.id]));
  const missing = codes.find((code) => !idByCode.has(code));
  if (missing !== undefined) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "expenseCategory", referenceCode: missing });
  }
  const categoryOf = (code: string) => idByCode.get(code)!;

  const period = await resolvePostingPeriod(tx, ctx, request.economicDate, envelope.commandId);
  const entryNumber = await nextEntryNumber(tx, ctx, request.branch, request.economicDate);
  const createdAt = new Date();
  const entry = {
    id: request.entryId,
    workspaceId: ctx.workspaceId,
    entryNumber,
    entryKind: "ALLOCATION" as const,
    direction: "EXPENSE" as const,
    categoryId: categoryOf(first.categoryCode),
    economicDate: request.economicDate,
    postingPeriodId: period.periodId,
    isLatePosting: period.isLatePosting,
    branchId: request.branch.id,
    description: request.description,
    amountMinor: 0n,
    currency: "XAF",
    paymentMethod: "OTHER" as const,
    estimateStatus: "ACTUAL" as const,
    status: "POSTED" as const,
    postedAt: createdAt,
    createdByCommandId: envelope.commandId,
    createdAt,
  };
  await tx.insert(financialEntries).values(entry);

  const postings = request.lines.map((line, index) => ({
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    financialEntryId: request.entryId,
    lineNo: index + 1,
    economicDate: request.economicDate,
    postingPeriodId: period.periodId,
    direction: "EXPENSE" as const,
    categoryId: categoryOf(line.categoryCode),
    branchId: request.branch.id,
    assetId: line.assetId ?? null,
    workOrderId: line.workOrderId ?? null,
    amountMinor: line.amountMinor,
    assetAttribution: "DIRECT" as const,
    activityAttribution: "DIRECT" as const,
    createdByCommandId: envelope.commandId,
    createdAt,
  }));
  await tx.insert(financialPostings).values(postings);

  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "financial_entry.posted",
    entityType: "financial_entry",
    entityId: request.entryId,
    afterState: {
      ...entry,
      amountMinor: 0,
      postedAt: createdAt.toISOString(),
      createdAt: createdAt.toISOString(),
      rowVersion: 1,
      postings: postings.map((posting) => ({
        ...posting,
        amountMinor: Number(posting.amountMinor),
        createdAt: createdAt.toISOString(),
      })),
    },
    changedFields: [
      "id",
      "entryNumber",
      "entryKind",
      "direction",
      "categoryId",
      "economicDate",
      "postingPeriodId",
      "isLatePosting",
      "branchId",
      "description",
      "amountMinor",
      "paymentMethod",
      "status",
      "postedAt",
      "postings",
    ],
  });

  return {
    entryId: request.entryId,
    entryNumber,
    warnings: period.isLatePosting ? ["LATE_POSTING"] : [],
  };
}
