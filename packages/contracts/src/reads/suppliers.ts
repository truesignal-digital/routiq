import { z } from "zod";
import { supplierKind } from "../commands/suppliers.js";
import { monthCode } from "./finance.js";
import { listResponse } from "./list.js";

/**
 * `GET /v1/suppliers` (ADR-0016). Core: every role that records expenses reads
 * it, because the expense and fuel forms pick from it. `q` searches the name
 * (case and spacing ignored); inactive suppliers are left out unless
 * `includeInactive=true`, which the Suppliers list sends and the pickers do not.
 */
export const supplierListQuery = z.object({
  q: z.string().trim().max(160).optional(),
  kind: supplierKind.optional(),
  includeInactive: z.enum(["true", "false"]).optional(),
});
export type SupplierListQuery = z.infer<typeof supplierListQuery>;

export const supplierListItem = z.object({
  id: z.uuid(),
  displayName: z.string(),
  kind: supplierKind,
  phone: z.string().nullable(),
  active: z.boolean(),
  /** So an edit can send it as expectedVersion. */
  rowVersion: z.number().int().positive(),
});
export const supplierListResponse = listResponse(supplierListItem);
export type SupplierListItem = z.infer<typeof supplierListItem>;

/**
 * `GET /v1/finance/supplier-spend?month=YYYY-MM` (#754). Posted expenses whose
 * economic date falls in the month, signed (a cancellation subtracts), grouped
 * by the supplier the entry names by id, inside the caller's branch and money
 * scope. Entries naming no supplier form the one `supplier: null` row, so the
 * rows sum to `totalMinor` and to the ledger's expenses for the month.
 */
export const supplierSpendQuery = z.object({
  month: monthCode,
});
export type SupplierSpendQuery = z.infer<typeof supplierSpendQuery>;

export const supplierSpendRow = z.object({
  /** Null on the row of entries that name no supplier from the list. */
  supplier: z
    .object({
      id: z.uuid(),
      displayName: z.string(),
      kind: supplierKind,
      active: z.boolean(),
    })
    .nullable(),
  amountMinor: z.number().int(),
  /** Lines the Entries list shows: a cancellation in the same month folds into its original. */
  entryCount: z.number().int().nonnegative(),
});

export const supplierSpendResponse = z.object({
  month: monthCode,
  /** The workspace currency (XAF for every pilot); amounts in minor units, exponent 0. */
  currency: z.string().length(3),
  /** Largest spend first; the `supplier: null` row last. */
  rows: z.array(supplierSpendRow),
  totalMinor: z.number().int(),
});
export type SupplierSpendRow = z.infer<typeof supplierSpendRow>;
export type SupplierSpendResponse = z.infer<typeof supplierSpendResponse>;
