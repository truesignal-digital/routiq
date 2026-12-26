import { z } from "zod";
import { periodCode } from "../commands/lock-period.js";
import { moneyMinor } from "../envelope.js";
import { nextStepPerson } from "./next-step.js";

/** The figures a page can ask to have explained. */
export const TRACE_FIGURES = ["PROFIT", "REVENUE", "EXPENSE"] as const;
export type TraceFigure = (typeof TRACE_FIGURES)[number];

/** Entries on the last level before "show more", and the most one answer carries. */
export const TRACE_ENTRIES_DEFAULT = 50;
export const TRACE_ENTRIES_MAX = 1000;

// Built inside a pure call for the same reason as the overview's schemas: the
// web reads this shape by its types only, and it must not ship in the bundle.

/**
 * `GET /v1/finance/trace`: one figure of a page, opened one level. `from` and
 * `to` are the page's own window, both inclusive. Every narrowing below is
 * applied to the posted lines, so the parts of a level always sum to the part
 * that opened it.
 */
export const financeTraceQuery = /* @__PURE__ */ (() =>
  z
    .object({
      of: z.enum(TRACE_FIGURES),
      from: z.iso.date(),
      to: z.iso.date(),
      /**
       * The figure of an accounting month: the entries posted in it, whatever
       * their date. `from` and `to` still date the ones waiting, which have no
       * posted month yet.
       */
      periodCode: periodCode.optional(),
      /** The branch the entries are filed under, as the page's branch filter. */
      branchId: z.uuid().optional(),
      /** The vehicle's own branch: how "Profit by branch" groups, whatever branch filed the entry. */
      vehicleBranchId: z.uuid().optional(),
      /**
       * One vehicle, or `NONE`: the money spent or earned on no vehicle, equal to
       * the overview's `ordinaryCompanyCostsMinor`. What store parts cost shows
       * only under vehicles, because it moved no money for the company.
       */
      assetId: z.union([z.uuid(), z.literal("NONE")]).optional(),
      /** A category's code. */
      category: z.string().min(1).max(64).optional(),
      /** Category codes left out, comma-separated: what "Everything else" is made of. */
      exceptCategories: z
        .string()
        .max(700)
        .transform((codes) => codes.split(",").filter((code) => code !== ""))
        .optional(),
      /** Splits by vehicle instead of by revenue and expenses, or by category. */
      by: z.enum(["VEHICLE"]).optional(),
      limit: z.coerce.number().int().min(1).max(TRACE_ENTRIES_MAX).default(TRACE_ENTRIES_DEFAULT),
    })
    .refine((query) => query.from <= query.to, { message: "from is after to" }))();
export type FinanceTraceQuery = z.infer<typeof financeTraceQuery>;

export const financeTraceResponse = /* @__PURE__ */ (() => {
  const count = z.number().int().nonnegative();
  const category = z.object({ code: z.string(), labelFr: z.string(), labelEn: z.string() });
  const vehicle = z.object({
    assetId: z.uuid(),
    assetCode: z.string(),
    registrationNumber: z.string().nullable(),
  });

  const entry = z.object({
    entryId: z.uuid(),
    entryNumber: z.string(),
    direction: z.enum(["REVENUE", "EXPENSE"]),
    economicDate: z.iso.date(),
    category,
    description: z.string().nullable(),
    counterpartyName: z.string().nullable(),
    /** The vehicles the entry names, by code. */
    assetCodes: z.array(z.string()),
    /** The part's movement when it is a store part's cost, not money that moved. */
    stockMovement: z.object({ itemName: z.string(), quantity: z.number() }).nullable(),
  });

  const part = z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("DIRECTION"),
      direction: z.enum(["REVENUE", "EXPENSE"]),
      amountMinor: moneyMinor,
      entryCount: count,
    }),
    z.object({ kind: z.literal("VEHICLE"), vehicle, amountMinor: moneyMinor, entryCount: count }),
    /** Money recorded on no vehicle: company costs, and revenue without a vehicle. */
    z.object({
      kind: z.literal("NO_VEHICLE"),
      direction: z.enum(["REVENUE", "EXPENSE"]),
      amountMinor: moneyMinor,
      entryCount: count,
    }),
    z.object({ kind: z.literal("CATEGORY"), category, amountMinor: moneyMinor, entryCount: count }),
    entry.extend({
      kind: z.literal("ENTRY"),
      /** What the entry adds to this level: its lines that match, less its cancellation. */
      amountMinor: moneyMinor,
      /** The whole entry as recorded, when only a share of it counts here; null otherwise. */
      wholeAmountMinor: moneyMinor.nullable(),
      /** Cancelled: the original and its cancellation, one row worth 0. */
      cancelled: z.boolean(),
    }),
    /** The entries beyond `limit`, so the level still adds up. */
    z.object({ kind: z.literal("REST"), amountMinor: moneyMinor, entryCount: count }),
  ]);

  return z.object({
    currency: z.string().length(3),
    of: z.enum(TRACE_FIGURES),
    from: z.iso.date(),
    to: z.iso.date(),
    /** The vehicle or category this level is narrowed to, named. */
    vehicle: vehicle.nullable(),
    category: category.nullable(),
    /** The figure. PROFIT is revenue minus expenses; REVENUE and EXPENSE are each positive when posted. */
    amountMinor: moneyMinor,
    /** Posted entries behind it. Zero: nothing was recorded in the window, which is not a result of zero. */
    entryCount: count,
    level: z.enum(["DIRECTIONS", "VEHICLES", "CATEGORIES", "ENTRIES"]),
    /**
     * Signed so they sum exactly to `amountMinor`: under PROFIT an expense is
     * negative, under EXPENSE it is positive.
     */
    parts: z.array(part),
    /** What the figure leaves out, over the same window and narrowing. */
    notCounted: z.object({
      waiting: z.object({
        count,
        amountMinor: moneyMinor.nonnegative(),
        revenueMinor: moneyMinor.nonnegative(),
        expenseMinor: moneyMinor.nonnegative(),
        entries: z.array(
          entry.extend({
            amountMinor: moneyMinor.nonnegative(),
            /** Who may decide it. Empty with `others` 0: nobody in the company can yet. */
            waitsFor: z.array(nextStepPerson),
            others: count,
          }),
        ),
      }),
      /** Posted entries in another currency. */
      otherCurrencyEntries: count,
    }),
  });
})();

export type FinanceTraceResponse = z.infer<typeof financeTraceResponse>;
export type FinanceTracePart = FinanceTraceResponse["parts"][number];
export type FinanceTraceWaitingEntry = FinanceTraceResponse["notCounted"]["waiting"]["entries"][number];
