import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * A Supplier is a Party in its supplier role (ADR-0016): a company the fleet
 * pays. The kind is the supplier role's own field; the name and phone belong
 * to the party.
 */
export const SUPPLIER_KINDS = ["GARAGE", "FUEL_STATION", "PARTS_SELLER", "OTHER"] as const;
export const supplierKind = z.enum(SUPPLIER_KINDS);
export type SupplierKind = z.infer<typeof supplierKind>;

/** Trimmed, so "Total " and "Total" are the same name to the duplicate check. */
export const supplierName = z.string().trim().min(1).max(160);
export const supplierPhone = z.string().trim().min(1).max(40);

/**
 * Created from the Suppliers list or straight from the supplier picker on the
 * expense and fuel forms, so every role that records expenses may run it. The
 * id is client-generated (offline): the form picks the new supplier before the
 * server has answered.
 */
export const registerSupplierPayload = z.strictObject({
  supplierId: z.uuid(),
  displayName: supplierName,
  kind: supplierKind,
  phone: supplierPhone.optional(),
});

export const registerSupplierCommand = z.strictObject({
  name: z.literal("register-supplier"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: registerSupplierPayload,
});

/**
 * Rename, re-kind, change or clear the phone, deactivate or reactivate. Fields
 * left out stay as they are; `phone: null` clears it. Needs the envelope's
 * `expectedVersion`. Entries keep the name they were recorded with.
 */
export const updateSupplierPayload = z
  .strictObject({
    supplierId: z.uuid(),
    displayName: supplierName.optional(),
    kind: supplierKind.optional(),
    phone: supplierPhone.nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine(
    (payload) =>
      payload.displayName !== undefined ||
      payload.kind !== undefined ||
      payload.phone !== undefined ||
      payload.active !== undefined,
    { message: "nothing to change" },
  );

export const updateSupplierCommand = z.strictObject({
  name: z.literal("update-supplier"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: updateSupplierPayload,
});

export type RegisterSupplierPayload = z.infer<typeof registerSupplierPayload>;
export type UpdateSupplierPayload = z.infer<typeof updateSupplierPayload>;
export type RegisterSupplierCommand = z.infer<typeof registerSupplierCommand>;
export type UpdateSupplierCommand = z.infer<typeof updateSupplierCommand>;
