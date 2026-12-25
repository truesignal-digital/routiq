import {
  registerSupplierPayload,
  updateSupplierPayload,
  type RegisterSupplierPayload,
  type UpdateSupplierPayload,
} from "@routiq/contracts";
import { and, eq, ne } from "drizzle-orm";
import { parties } from "../db/schema.js";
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
  "phone",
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
    phone: row.phone,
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

/**
 * Every role that records expenses, so the picker on the expense and fuel
 * forms can create a missing supplier without leaving the form (ADR-0016).
 * Workspace-wide like categories: a garage serves every branch.
 */
const registerSupplier: CommandDefinition<RegisterSupplierPayload> = {
  name: "register-supplier",
  version: 1,
  module: "CORE",
  allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"],
  payloadSchema: registerSupplierPayload,
  branchAuthorization: { kind: "workspace" },

  async execute(tx, ctx, envelope, payload) {
    const normalizedName = normalizePartyName(payload.displayName);
    await assertNameFree(tx, ctx, normalizedName);

    const [row] = await tx
      .insert(parties)
      .values({
        id: payload.supplierId,
        workspaceId: ctx.workspaceId,
        displayName: payload.displayName,
        normalizedName,
        partyType: "COMPANY",
        supplierKind: payload.kind,
        ...(payload.phone === undefined ? {} : { phone: payload.phone }),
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
  },
};

/**
 * Rename, re-kind, change or clear the phone, deactivate or reactivate. The
 * entries already recorded keep the name they were written with. Renaming
 * and reactivating meet the same duplicate check as registering.
 */
const updateSupplier: CommandDefinition<UpdateSupplierPayload> = {
  name: "update-supplier",
  version: 1,
  module: "CORE",
  allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE"],
  payloadSchema: updateSupplierPayload,
  branchAuthorization: { kind: "workspace" },

  async execute(tx, ctx, envelope, payload) {
    const before = await findSupplier(tx, ctx, payload.supplierId);
    if (!before) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "supplier",
        referenceId: payload.supplierId,
      });
    }
    checkOptimisticVersion(envelope, before.rowVersion);

    const displayName = payload.displayName ?? before.displayName;
    const normalizedName = normalizePartyName(displayName);
    const active = payload.active ?? before.active;
    if (active && (normalizedName !== before.normalizedName || !before.active)) {
      await assertNameFree(tx, ctx, normalizedName, before.id);
    }

    const next = {
      displayName,
      normalizedName,
      supplierKind: payload.kind ?? before.supplierKind,
      phone: payload.phone === undefined ? before.phone : payload.phone,
      active,
    };
    const changed = (Object.keys(next) as Array<keyof typeof next>).filter(
      (field) => next[field] !== before[field],
    );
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
  },
};

registerCommand(registerSupplier);
registerCommand(updateSupplier);
