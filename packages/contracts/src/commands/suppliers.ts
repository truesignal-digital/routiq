import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * A Supplier is a Party in its supplier role (ADR-0016): a company the fleet
 * pays. The kind is the supplier role's own field; the name and phone belong
 * to the party. Since #888 the type is a SUPPLIER_TYPE category each company
 * extends; these four codes are the ones every company starts with, and the
 * only ones version 1 of the commands knows.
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

/** The type's words as typed in the form, in the company's own language. */
export const supplierTypeLabel = z.string().trim().min(1).max(60);

/**
 * A type the company already has, by its category code, or a new one by the
 * words typed. The server reuses a type of the same name (case and accents
 * ignored) before it creates one, so two people typing "Pneus" get one type.
 */
export const supplierTypeChoice = z.union([
  z.strictObject({ code: z.string().regex(/^[A-Z][A-Z0-9_]*$/).max(40) }),
  z.strictObject({ label: supplierTypeLabel }),
]);
export type SupplierTypeChoice = z.infer<typeof supplierTypeChoice>;

export const SUPPLIER_CONTACT_MAX = {
  contactName: 120,
  phone: 40,
  email: 160,
  address: 240,
  town: 80,
  locationNote: 240,
} as const;

const contactText = (max: number) => z.string().trim().min(1).max(max);

/** How to reach the supplier and where to find it. All optional, always. */
const supplierContact = {
  contactName: contactText(SUPPLIER_CONTACT_MAX.contactName),
  phone: supplierPhone,
  email: z.string().trim().max(SUPPLIER_CONTACT_MAX.email).pipe(z.email()),
  address: contactText(SUPPLIER_CONTACT_MAX.address),
  town: contactText(SUPPLIER_CONTACT_MAX.town),
  /** In words, as people give directions: "derrière la station Total". */
  locationNote: contactText(SUPPLIER_CONTACT_MAX.locationNote),
};

/** Version 2 (#888): the type is the company's own, and the contact details. */
export const registerSupplierV2Payload = z.strictObject({
  supplierId: z.uuid(),
  displayName: supplierName,
  type: supplierTypeChoice,
  contactName: supplierContact.contactName.optional(),
  phone: supplierContact.phone.optional(),
  email: supplierContact.email.optional(),
  address: supplierContact.address.optional(),
  town: supplierContact.town.optional(),
  locationNote: supplierContact.locationNote.optional(),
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

/** Version 2 (#888). Fields left out stay as they are; null clears a contact field. */
export const updateSupplierV2Payload = z
  .strictObject({
    supplierId: z.uuid(),
    displayName: supplierName.optional(),
    type: supplierTypeChoice.optional(),
    contactName: supplierContact.contactName.nullable().optional(),
    phone: supplierContact.phone.nullable().optional(),
    email: supplierContact.email.nullable().optional(),
    address: supplierContact.address.nullable().optional(),
    town: supplierContact.town.nullable().optional(),
    locationNote: supplierContact.locationNote.nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine(({ supplierId: _supplierId, ...changes }) => Object.values(changes).some((value) => value !== undefined), {
    message: "nothing to change",
  });

export const updateSupplierCommand = z.strictObject({
  name: z.literal("update-supplier"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: updateSupplierPayload,
});

export type RegisterSupplierPayload = z.infer<typeof registerSupplierPayload>;
export type UpdateSupplierPayload = z.infer<typeof updateSupplierPayload>;
export type RegisterSupplierV2Payload = z.infer<typeof registerSupplierV2Payload>;
export type UpdateSupplierV2Payload = z.infer<typeof updateSupplierV2Payload>;
export type RegisterSupplierCommand = z.infer<typeof registerSupplierCommand>;
export type UpdateSupplierCommand = z.infer<typeof updateSupplierCommand>;
