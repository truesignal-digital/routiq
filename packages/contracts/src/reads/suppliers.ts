import { z } from "zod";
import { monthCode } from "./finance.js";
import { listResponse } from "./list.js";

/**
 * `GET /v1/suppliers` (ADR-0016). Core: every role that records expenses reads
 * it, because the expense and fuel forms pick from it. `q` searches the name,
 * the type's words and the town (case and spacing ignored); `kind` is a
 * SUPPLIER_TYPE code. Inactive suppliers are left out unless
 * `includeInactive=true`, which the Suppliers list sends and the pickers do not;
 * `status` narrows to one of the two.
 */
export const SUPPLIER_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];
export const supplierListQuery = z.object({
  q: z.string().trim().max(160).optional(),
  kind: z.string().trim().min(1).max(40).optional(),
  includeInactive: z.enum(["true", "false"]).optional(),
  status: z.enum(SUPPLIER_STATUSES).optional(),
});
export type SupplierListQuery = z.infer<typeof supplierListQuery>;

/** The supplier's type as the company words it, also when it is no longer offered. */
export const supplierType = z.object({
  code: z.string(),
  labelFr: z.string(),
  labelEn: z.string(),
});
export type SupplierType = z.infer<typeof supplierType>;

export const supplierListItem = z.object({
  id: z.uuid(),
  displayName: z.string(),
  /** The type's code, kept beside `type` for readers built before #888. */
  kind: z.string(),
  type: supplierType,
  contactName: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  town: z.string().nullable(),
  locationNote: z.string().nullable(),
  active: z.boolean(),
  /** So an edit can send it as expectedVersion. */
  rowVersion: z.number().int().positive(),
});
export const supplierListResponse = listResponse(supplierListItem);
export type SupplierListItem = z.infer<typeof supplierListItem>;

/**
 * `GET /v1/finance/supplier-spend?month=YYYY-MM` (#754). Posted expenses the
 * month counts (one that came after its month was closed counts in the month
 * it was posted in), signed (a cancellation subtracts), grouped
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
      kind: z.string(),
      type: supplierType,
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
