import {
  endWarrantyPayload,
  recordWarrantyPayload,
  type EndWarrantyPayload,
  type RecordWarrantyPayload,
} from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { assets, vehicleWarranties } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { assetBranchIds } from "./branch-authorization.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandDefinition,
} from "./dispatcher.js";
import { requireActiveSupplier } from "./suppliers.js";

type WarrantyRow = typeof vehicleWarranties.$inferSelect;
type WarrantyTerms = Pick<
  WarrantyRow,
  "startDate" | "endDate" | "kmLimit" | "supplierId" | "supplierName" | "note" | "endReason"
>;
type Ctx = Parameters<CommandDefinition<RecordWarrantyPayload>["execute"]>[1];
type Envelope = Parameters<CommandDefinition<RecordWarrantyPayload>["execute"]>[2];

const NOT_CURRENT = "WARRANTY_NOT_CURRENT";

/** The version a correction or an early end replaces: on this vehicle, and not already ended. */
async function requireReplaceable(
  tx: TenantTx,
  ctx: Ctx,
  assetId: string,
  warrantyId: string,
): Promise<WarrantyRow> {
  const row = await tx.query.vehicleWarranties.findFirst({
    where: and(
      eq(vehicleWarranties.workspaceId, ctx.workspaceId),
      eq(vehicleWarranties.id, warrantyId),
      eq(vehicleWarranties.assetId, assetId),
    ),
  });
  if (!row) throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "warranty" });
  if (row.endReason !== null) throw new CommandError(409, NOT_CURRENT, { warrantyId });
  return row;
}

function isSupersedesConflict(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown; constraint?: unknown } } | null)?.cause;
  return cause?.code === "23505" && cause.constraint === "vehicle_warranties_supersedes_uq";
}

async function insertVersion(
  tx: TenantTx,
  ctx: Ctx,
  envelope: Envelope,
  eventType: "warranty.recorded" | "warranty.corrected" | "warranty.ended",
  version: { id: string; assetId: string; supersedesWarrantyId: string | null; terms: WarrantyTerms },
) {
  const { id, assetId, supersedesWarrantyId, terms } = version;
  try {
    await tx.insert(vehicleWarranties).values({
      ...terms,
      id,
      workspaceId: ctx.workspaceId,
      assetId,
      supersedesWarrantyId,
      createdByCommandId: envelope.commandId,
    });
  } catch (error) {
    // Two people acted on the same version: the index lets one through.
    if (isSupersedesConflict(error)) {
      throw new CommandError(409, NOT_CURRENT, { warrantyId: supersedesWarrantyId });
    }
    throw error;
  }
  const { endReason, ...rest } = terms;
  const afterState = {
    id,
    workspaceId: ctx.workspaceId,
    assetId,
    ...rest,
    reason: endReason,
    supersedesWarrantyId,
    createdByCommandId: envelope.commandId,
  };
  await appendAuditEvent(tx, ctx, envelope, {
    eventType,
    entityType: "vehicle_warranty",
    entityId: id,
    afterState,
    changedFields: Object.keys(afterState),
  });
  return { recordId: id, rowVersion: 1 };
}

const recordWarranty: CommandDefinition<RecordWarrantyPayload> = {
  name: "record-warranty",
  version: 1,
  module: "ASSETS",
  allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE"],
  payloadSchema: recordWarrantyPayload,
  operationalAssetId: (payload) => payload.assetId,
  branchAuthorization: {
    kind: "branches",
    resolve: (tx, ctx, payload) => assetBranchIds(tx, ctx, [payload.assetId]),
  },

  async execute(tx, ctx, envelope, payload) {
    await requireAsset(tx, ctx, payload.assetId);
    const replaced =
      payload.supersedesWarrantyId === undefined
        ? undefined
        : await requireReplaceable(tx, ctx, payload.assetId, payload.supersedesWarrantyId);
    // A date put right must not fail because the supplier was archived since.
    const supplierName =
      replaced?.supplierId === payload.supplierId
        ? replaced.supplierName
        : (await requireActiveSupplier(tx, ctx, payload.supplierId)).displayName;

    return insertVersion(tx, ctx, envelope, replaced ? "warranty.corrected" : "warranty.recorded", {
      id: payload.warrantyId,
      assetId: payload.assetId,
      supersedesWarrantyId: replaced?.id ?? null,
      terms: {
        startDate: payload.startDate,
        endDate: payload.endDate,
        kmLimit: payload.kmLimit ?? null,
        supplierId: payload.supplierId,
        supplierName,
        note: payload.note ?? null,
        endReason: null,
      },
    });
  },
};

const endWarranty: CommandDefinition<EndWarrantyPayload> = {
  name: "end-warranty",
  version: 1,
  module: "ASSETS",
  allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE"],
  payloadSchema: endWarrantyPayload,
  operationalAssetId: (payload) => payload.assetId,
  branchAuthorization: {
    kind: "branches",
    resolve: (tx, ctx, payload) => assetBranchIds(tx, ctx, [payload.assetId]),
  },

  async execute(tx, ctx, envelope, payload) {
    await requireAsset(tx, ctx, payload.assetId);
    const ended = await requireReplaceable(tx, ctx, payload.assetId, payload.endsWarrantyId);
    return insertVersion(tx, ctx, envelope, "warranty.ended", {
      id: payload.warrantyId,
      assetId: payload.assetId,
      supersedesWarrantyId: ended.id,
      terms: {
        startDate: ended.startDate,
        endDate: ended.endDate,
        kmLimit: ended.kmLimit,
        supplierId: ended.supplierId,
        supplierName: ended.supplierName,
        note: ended.note,
        endReason: payload.reason,
      },
    });
  },
};

async function requireAsset(tx: TenantTx, ctx: Ctx, assetId: string): Promise<void> {
  const asset = await tx.query.assets.findFirst({
    columns: { id: true },
    where: and(eq(assets.workspaceId, ctx.workspaceId), eq(assets.id, assetId)),
  });
  if (!asset) throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "asset" });
}

registerCommand(recordWarranty);
registerCommand(endWarranty);
