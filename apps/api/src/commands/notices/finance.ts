import { moneyReadScope, type Role } from "@routiq/contracts";
import { and, eq, isNotNull } from "drizzle-orm";
import { categories, financialEntries, financialPostings, workOrders } from "../../db/schema.js";
import { receiptActor } from "../makers.js";
import { decidersOf, makerOf } from "./recipients.js";
import { registerNoticeRules, SETTLES, type NoticeContext, type NoticeRule } from "./registry.js";

async function entryOf({ tx, ctx, event }: NoticeContext) {
  const [row] = await tx
    .select({
      id: financialEntries.id,
      status: financialEntries.status,
      branchId: financialEntries.branchId,
      number: financialEntries.entryNumber,
      direction: financialEntries.direction,
      amountMinor: financialEntries.amountMinor,
      currency: financialEntries.currency,
      description: financialEntries.description,
      categoryLabelFr: categories.labelFr,
      categoryLabelEn: categories.labelEn,
      rejectedReason: financialEntries.rejectedReason,
      createdByCommandId: financialEntries.createdByCommandId,
    })
    .from(financialEntries)
    .innerJoin(
      categories,
      and(eq(categories.workspaceId, financialEntries.workspaceId), eq(categories.id, financialEntries.categoryId)),
    )
    .where(and(eq(financialEntries.workspaceId, ctx.workspaceId), eq(financialEntries.id, event.entityId)));
  if (row === undefined) throw new Error("entry of its own audit event not found");
  const { number, direction, amountMinor, currency, description, categoryLabelFr, categoryLabelEn, ...rest } = row;
  return {
    ...rest,
    amountMinor,
    direction,
    facts: {
      number,
      direction,
      amountMinor: Number(amountMinor),
      currency,
      description,
      categoryLabelFr,
      categoryLabelEn,
    },
  };
}

/** The repair the entry pays for, which is where the workshop reads its own costs. */
async function repairOf({ tx, ctx, event }: NoticeContext) {
  const [row] = await tx
    .select({ id: workOrders.id, assetId: workOrders.assetId })
    .from(financialPostings)
    .innerJoin(
      workOrders,
      and(eq(workOrders.workspaceId, financialPostings.workspaceId), eq(workOrders.id, financialPostings.workOrderId)),
    )
    .where(
      and(
        eq(financialPostings.workspaceId, ctx.workspaceId),
        eq(financialPostings.financialEntryId, event.entityId),
        isNotNull(financialPostings.workOrderId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** A trip's price stays hidden from a driver, even on a sheet they sent (#593). */
function mayReadDirection(role: Role, direction: "REVENUE" | "EXPENSE"): boolean {
  const scope = moneyReadScope(role);
  return direction === "EXPENSE" || scope === "LEDGER" || scope === "BRANCH_ENTRIES";
}

const entryWaits: NoticeRule = {
  // An edit asks again only when the amount moved: another approver may now decide it.
  appliesTo: (event) =>
    event.eventType !== "financial_entry.updated" || event.changedFields?.includes("amountMinor") === true,
  async draft(notice) {
    const entry = await entryOf(notice);
    if (entry.status !== "SUBMITTED") return undefined;
    return {
      event: "ENTRY_WAITING",
      branchId: entry.branchId,
      facts: entry.facts,
      recipients: await decidersOf(notice, {
        command: "approve-entry",
        branchId: entry.branchId,
        makerId: await receiptActor(notice.tx, notice.ctx, entry.createdByCommandId),
        context: {
          branchId: entry.branchId,
          amountMinor: entry.amountMinor < 0n ? -entry.amountMinor : entry.amountMinor,
        },
      }),
    };
  },
};

const entryRefused: NoticeRule = {
  async draft(notice) {
    const entry = await entryOf(notice);
    const maker = await makerOf(
      notice,
      await receiptActor(notice.tx, notice.ctx, entry.createdByCommandId),
      entry.branchId,
    );
    return {
      event: "ENTRY_REFUSED",
      branchId: entry.branchId,
      facts: { ...entry.facts, reason: entry.rejectedReason, repair: await repairOf(notice) },
      recipients: maker.filter((member) => mayReadDirection(member.role, entry.direction)),
    };
  },
};

registerNoticeRules("financial_entry", {
  "financial_entry.submitted": entryWaits,
  "financial_entry.updated": entryWaits,
  "financial_entry.posted": SETTLES,
  "financial_entry.approved": SETTLES,
  "financial_entry.rejected": entryRefused,
});
