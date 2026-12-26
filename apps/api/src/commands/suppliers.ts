import {
  type CommandEnvelope,
  registerSupplierPayload,
  registerSupplierV2Payload,
  updateSupplierPayload,
  updateSupplierV2Payload,
  type RegisterSupplierPayload,
  type RegisterSupplierV2Payload,
  type SupplierTypeChoice,
  type UpdateSupplierPayload,
  type UpdateSupplierV2Payload,
} from "@routiq/contracts";
import { and, asc, eq, ne } from "drizzle-orm";
import { categories, parties } from "../db/schema.js";
import { CATEGORY_FIELDS, categoryState } from "./category.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";

type PartyRow = typeof parties.$inferSelect;

/**
 * The duplicate and search key (ADR-0016): trimmed, lower-case, single spaces.
 * "Garage  Central " and "garage central" are the same name. The list read
 * normalizes its `q` with this too, so search and the duplicate check agree.
 */
export function normalizePartyName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

const PARTY_FIELDS = [
  "id",
  "workspaceId",
  "displayName",
  "normalizedName",
  "partyType",
  "supplierKind",
  "contactName",
  "phone",
  "email",
  "address",
  "town",
  "locationNote",
  "active",
  "rowVersion",
  "createdByCommandId",
] as const;

function partyState(row: PartyRow): Record<string, unknown> {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    displayName: row.displayName,
    normalizedName: row.normalizedName,
    partyType: row.partyType,
    supplierKind: row.supplierKind,
    contactName: row.contactName,
    phone: row.phone,
    email: row.email,
    address: row.address,
    town: row.town,
    locationNote: row.locationNote,
    active: row.active,
    rowVersion: row.rowVersion,
    createdByCommandId: row.createdByCommandId,
  };
}

/**
 * Refuses a name another active party of the workspace already holds, with the
 * code the form shows inline. The partial unique index
 * `parties_ws_active_name_uq` is the race backstop, mapped to the same code by
 * the dispatcher.
 */
async function assertNameFree(
  tx: Tx,
  ctx: CommandContext,
  normalizedName: string,
  exceptPartyId?: string,
): Promise<void> {
  const [holder] = await tx
    .select({ id: parties.id })
    .from(parties)
    .where(
      and(
        eq(parties.workspaceId, ctx.workspaceId),
        eq(parties.normalizedName, normalizedName),
        eq(parties.active, true),
        ...(exceptPartyId === undefined ? [] : [ne(parties.id, exceptPartyId)]),
      ),
    )
    .limit(1);
  if (holder) {
    throw new CommandError(409, "PARTY_NAME_TAKEN", { partyId: holder.id });
  }
}

/** A party of this workspace in its supplier role, for update and for record-expense v2. */
export async function findSupplier(
  tx: Tx,
  ctx: CommandContext,
  supplierId: string,
): Promise<PartyRow | undefined> {
  const [row] = await tx
    .select()
    .from(parties)
    .where(and(eq(parties.workspaceId, ctx.workspaceId), eq(parties.id, supplierId)))
    .limit(1);
  return row?.supplierKind == null ? undefined : row;
}

/**
 * The supplier a new record names (ADR-0016): a party of this workspace,
 * active, in its supplier role. Anything else is REFERENCE_NOT_FOUND, the same
 * answer whether the id is another workspace's, unknown, or no longer offered.
 * The record stores the id and the name at this moment, so a later rename
 * leaves what it said alone.
 */
export async function requireActiveSupplier(tx: Tx, ctx: CommandContext, supplierId: string): Promise<PartyRow> {
  const supplier = await findSupplier(tx, ctx, supplierId);
  if (!supplier || !supplier.active) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "supplier", referenceId: supplierId });
  }
  return supplier;
}

type CategoryRow = typeof categories.$inferSelect;

/** Two people typing "Pneus" and "pneus " mean one type; so do "Pieces" and "Pièces". */
function typeNameKey(label: string): string {
  return normalizePartyName(label.normalize("NFD").replace(/\p{M}/gu, ""));
}

/** The words as a category code: "Vendeur de pneus" → VENDEUR_DE_PNEUS. */
function typeCodeFrom(label: string): string {
  const words = typeNameKey(label)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "");
  return (words === "" ? "TYPE" : words).slice(0, 34).replace(/_+$/, "");
}

/**
 * The category code a supplier's chosen type is stored as (#888). A code must be
 * one the company offers. New words reuse the type of that name, reactivated
 * when it was retired, or create it: whoever may write the supplier may name
 * what it is, in the same command, with the category's own audit event.
 */
async function resolveSupplierType(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  choice: SupplierTypeChoice,
  current?: string | null,
): Promise<string> {
  const types = () =>
    tx
      .select()
      .from(categories)
      .where(and(eq(categories.workspaceId, ctx.workspaceId), eq(categories.kind, "SUPPLIER_TYPE")))
      .orderBy(asc(categories.code));

  if ("code" in choice) {
    if (choice.code === current) return choice.code;
    const known = (await types()).find((type) => type.code === choice.code);
    if (!known?.active) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "category",
        referenceId: choice.code,
      });
    }
    return known.code;
  }

  const key = typeNameKey(choice.label);
  const base = typeCodeFrom(choice.label);
  const named = (rows: CategoryRow[]) => {
    const same = rows.filter((type) => typeNameKey(type.labelFr) === key || typeNameKey(type.labelEn) === key);
    return same.find((type) => type.active) ?? same[0];
  };

  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const rows = await types();
    const existing = named(rows);
    if (existing !== undefined) {
      if (!existing.active) await reactivateType(tx, ctx, envelope, existing);
      return existing.code;
    }
    const code = attempt === 1 ? base : `${base}_${attempt}`;
    if (rows.some((type) => type.code === code)) continue;
    // Nothing returned: another command took this code since the select. The
    // next pass reads its row and reuses it when the name is the same.
    const [created] = await tx
      .insert(categories)
      .values({
        workspaceId: ctx.workspaceId,
        kind: "SUPPLIER_TYPE",
        code,
        labelFr: choice.label,
        labelEn: choice.label,
        active: true,
        createdByCommandId: envelope.commandId,
      })
      .onConflictDoNothing()
      .returning();
    if (created === undefined) continue;
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "category.created",
      entityType: "category",
      entityId: created.id,
      afterState: categoryState(created),
      changedFields: CATEGORY_FIELDS,
    });
    return created.code;
  }
  throw new CommandError(409, "DUPLICATE_CATEGORY_CODE", { kind: "SUPPLIER_TYPE", code: base });
}

async function reactivateType(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  before: CategoryRow,
): Promise<void> {
  const [row] = await tx
    .update(categories)
    .set({ active: true, rowVersion: before.rowVersion + 1 })
    .where(and(eq(categories.workspaceId, ctx.workspaceId), eq(categories.id, before.id)))
    .returning();
  if (!row) throw new Error("categories update returned no row");
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "category.reactivated",
    entityType: "category",
    entityId: row.id,
    beforeState: categoryState(before),
    afterState: categoryState(row),
    changedFields: ["active", "rowVersion"],
  });
}

const CONTACT_FIELDS = ["contactName", "phone", "email", "address", "town", "locationNote"] as const;
type Contact = Partial<Record<(typeof CONTACT_FIELDS)[number], string | null | undefined>>;

async function insertSupplier(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  supplier: { id: string; displayName: string; type: SupplierTypeChoice | { kind: string }; contact: Contact },
) {
  const normalizedName = normalizePartyName(supplier.displayName);
  await assertNameFree(tx, ctx, normalizedName);
  const supplierKind =
    "kind" in supplier.type ? supplier.type.kind : await resolveSupplierType(tx, ctx, envelope, supplier.type);

  const [row] = await tx
    .insert(parties)
    .values({
      id: supplier.id,
      workspaceId: ctx.workspaceId,
      displayName: supplier.displayName,
      normalizedName,
      partyType: "COMPANY",
      supplierKind,
      ...supplier.contact,
      active: true,
      createdByCommandId: envelope.commandId,
    })
    .returning();
  if (!row) throw new Error("parties insert returned no row");

  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "supplier.registered",
    entityType: "supplier",
    entityId: row.id,
    afterState: partyState(row),
    changedFields: [...PARTY_FIELDS],
  });

  return { recordId: row.id, rowVersion: row.rowVersion };
}

/**
 * Every role that records expenses, so the picker on the expense and fuel
 * forms can create a missing supplier without leaving the form (ADR-0016).
 * Workspace-wide like categories: a garage serves every branch.
 */
const REGISTER_ROLES = ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const;

const registerSupplierV1: CommandDefinition<RegisterSupplierPayload> = {
  name: "register-supplier",
  version: 1,
  module: "CORE",
  allowedRoles: [...REGISTER_ROLES],
  payloadSchema: registerSupplierPayload,
  branchAuthorization: { kind: "workspace" },
  execute: (tx, ctx, envelope, payload) =>
    insertSupplier(tx, ctx, envelope, {
      id: payload.supplierId,
      displayName: payload.displayName,
      type: { kind: payload.kind },
      contact: { phone: payload.phone },
    }),
};

/** Version 2 (#888): a type from the company's own list or a new one, and the contact details. */
const registerSupplierV2: CommandDefinition<RegisterSupplierV2Payload> = {
  name: "register-supplier",
  version: 2,
  module: "CORE",
  allowedRoles: [...REGISTER_ROLES],
  payloadSchema: registerSupplierV2Payload,
  branchAuthorization: { kind: "workspace" },
  execute: (tx, ctx, envelope, { supplierId, displayName, type, ...contact }) =>
    insertSupplier(tx, ctx, envelope, { id: supplierId, displayName, type, contact }),
};

/**
 * Rename, change the type or the contact details, deactivate or reactivate. The
 * entries already recorded keep the name they were written with. Renaming
 * and reactivating meet the same duplicate check as registering.
 */
async function changeSupplier(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  supplierId: string,
  change: {
    displayName?: string | undefined;
    type?: SupplierTypeChoice | { kind: string } | undefined;
    contact: Contact;
    active?: boolean | undefined;
  },
) {
  const before = await findSupplier(tx, ctx, supplierId);
  if (!before) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", {
      referenceType: "supplier",
      referenceId: supplierId,
    });
  }
  checkOptimisticVersion(envelope, before.rowVersion);

  const displayName = change.displayName ?? before.displayName;
  const normalizedName = normalizePartyName(displayName);
  const active = change.active ?? before.active;
  if (active && (normalizedName !== before.normalizedName || !before.active)) {
    await assertNameFree(tx, ctx, normalizedName, before.id);
  }

  const { type } = change;
  const supplierKind =
    type === undefined
      ? before.supplierKind
      : "kind" in type
        ? type.kind
        : await resolveSupplierType(tx, ctx, envelope, type, before.supplierKind);
  const kept = (field: (typeof CONTACT_FIELDS)[number]) => {
    const value = change.contact[field];
    return value === undefined ? before[field] : value;
  };
  const next = {
    displayName,
    normalizedName,
    supplierKind,
    contactName: kept("contactName"),
    phone: kept("phone"),
    email: kept("email"),
    address: kept("address"),
    town: kept("town"),
    locationNote: kept("locationNote"),
    active,
  };
  const changed = (Object.keys(next) as Array<keyof typeof next>).filter((field) => next[field] !== before[field]);
  if (changed.length === 0) {
    // Nothing would change: the caller's picture is current, so answer as a
    // no-op refusal rather than bumping the version for nothing.
    throw new CommandError(409, "INVALID_STATE_TRANSITION", {
      entityType: "supplier",
      reason: "no_change",
    });
  }

  const [row] = await tx
    .update(parties)
    .set({ ...next, rowVersion: before.rowVersion + 1 })
    .where(and(eq(parties.workspaceId, ctx.workspaceId), eq(parties.id, before.id)))
    .returning();
  if (!row) throw new Error("parties update returned no row");

  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "supplier.updated",
    entityType: "supplier",
    entityId: row.id,
    beforeState: partyState(before),
    afterState: partyState(row),
    changedFields: [...changed, "rowVersion"],
  });

  return { recordId: row.id, rowVersion: row.rowVersion };
}

const UPDATE_ROLES = ["DIRECTOR", "ADMIN", "FINANCE"] as const;

const updateSupplierV1: CommandDefinition<UpdateSupplierPayload> = {
  name: "update-supplier",
  version: 1,
  module: "CORE",
  allowedRoles: [...UPDATE_ROLES],
  payloadSchema: updateSupplierPayload,
  branchAuthorization: { kind: "workspace" },
  execute: (tx, ctx, envelope, payload) =>
    changeSupplier(tx, ctx, envelope, payload.supplierId, {
      displayName: payload.displayName,
      type: payload.kind === undefined ? undefined : { kind: payload.kind },
      contact: { phone: payload.phone },
      active: payload.active,
    }),
};

const updateSupplierV2: CommandDefinition<UpdateSupplierV2Payload> = {
  name: "update-supplier",
  version: 2,
  module: "CORE",
  allowedRoles: [...UPDATE_ROLES],
  payloadSchema: updateSupplierV2Payload,
  branchAuthorization: { kind: "workspace" },
  execute: (tx, ctx, envelope, { supplierId, displayName, type, active, ...contact }) =>
    changeSupplier(tx, ctx, envelope, supplierId, { displayName, type, contact, active }),
};

registerCommand(registerSupplierV1);
registerCommand(registerSupplierV2);
registerCommand(updateSupplierV1);
registerCommand(updateSupplierV2);
