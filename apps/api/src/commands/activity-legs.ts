import {
  recordMeterReadingPayload,
  recordMovementLegPayload,
  type CommandOrigin,
  type CommandWarningCode,
  type LegEndpoint,
} from "@routiq/contracts";
import { and, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  activities,
  activityAssetSegments,
  assets,
  meterReadings,
  movementLegs,
} from "../db/schema.js";
import { assetBranchIds } from "./branch-authorization.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";
import { isModuleEnabled } from "../modules/registry.js";
import { assertOwnTrip } from "./own-records.js";
import { resolveOrCreatePlace } from "./places.js";

type RecordMovementLegPayload = z.infer<typeof recordMovementLegPayload>;
type RecordMeterReadingPayload = z.infer<typeof recordMeterReadingPayload>;

interface OpenActivity {
  id: string;
  branchId: string;
  status: (typeof activities.$inferSelect)["status"];
}

async function loadOpenActivity(
  tx: Tx,
  ctx: CommandContext,
  activityId: string,
  origin: CommandOrigin,
): Promise<OpenActivity> {
  const [activity] = await tx
    .select({
      id: activities.id,
      branchId: activities.branchId,
      status: activities.status,
    })
    .from(activities)
    .where(and(eq(activities.workspaceId, ctx.workspaceId), eq(activities.id, activityId)))
    .limit(1);
  if (!activity) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", {
      referenceType: "activity",
      referenceCode: activityId,
    });
  }
  // A driver writes legs onto their own trips only (#592).
  await assertOwnTrip(tx, ctx, ["DRIVER"], activity, origin);
  if (activity.status !== "OPEN") {
    // Reopening is the ceremony (§5.1: ReopenActivity costs one approval);
    // silently appending to a closed job would make its completeness a lie.
    // A planned trip has not started and a cancelled one never will
    // (ADR-0012 §3): legs wait for start-planned-trip.
    throw new CommandError(409, "INVALID_STATE_TRANSITION", {
      entityType: "activity",
      status: activity.status,
    });
  }
  return activity;
}

async function resolveEndpoint(
  tx: Tx,
  ctx: CommandContext,
  endpoint: LegEndpoint,
  commandId: string,
): Promise<{ placeId?: string; text?: string }> {
  if (endpoint.kind === "text") return { text: endpoint.text };
  const placeId = await resolveOrCreatePlace(
    tx,
    ctx,
    { placeId: endpoint.placeId, name: endpoint.name },
    commandId,
  );
  return { placeId };
}

/**
 * Appending a leg mutates nothing on the activity, so it carries no
 * expectedVersion — row_version belongs to the row you change. An offline client
 * could not know a current version anyway, and §6 is explicit that physical
 * facts captured in the field are accepted, not rejected.
 */
const recordMovementLeg: CommandDefinition<RecordMovementLegPayload> = {
  name: "record-movement-leg",
  version: 1,
  module: "ACTIVITIES",
  allowedRoles: ["DIRECTOR", "ADMIN", "DRIVER"],
  payloadSchema: recordMovementLegPayload,

  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const [activity] = await tx
        .select({ branchId: activities.branchId })
        .from(activities)
        .where(
          and(
            eq(activities.workspaceId, ctx.workspaceId),
            eq(activities.id, payload.activityId),
          ),
        )
        .limit(1);
      return activity ? [activity.branchId] : [];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    await loadOpenActivity(tx, ctx, payload.activityId, envelope.origin);

    if (payload.segmentId !== undefined) {
      const [segment] = await tx
        .select({ id: activityAssetSegments.id })
        .from(activityAssetSegments)
        .where(
          and(
            eq(activityAssetSegments.workspaceId, ctx.workspaceId),
            eq(activityAssetSegments.id, payload.segmentId),
            eq(activityAssetSegments.activityId, payload.activityId),
          ),
        )
        .limit(1);
      if (!segment) {
        throw new CommandError(422, "REFERENCE_NOT_FOUND", {
          referenceType: "segment",
          referenceCode: payload.segmentId,
        });
      }
    }

    const [origin, destination] = await Promise.all([
      resolveEndpoint(tx, ctx, payload.origin, envelope.commandId),
      resolveEndpoint(tx, ctx, payload.destination, envelope.commandId),
    ]);

    await tx.insert(movementLegs).values({
      id: payload.legId,
      workspaceId: ctx.workspaceId,
      activityId: payload.activityId,
      legNo: payload.legNo,
      ...(payload.segmentId === undefined ? {} : { segmentId: payload.segmentId }),
      ...(origin.placeId === undefined ? {} : { originPlaceId: origin.placeId }),
      ...(origin.text === undefined ? {} : { originText: origin.text }),
      ...(destination.placeId === undefined
        ? {}
        : { destinationPlaceId: destination.placeId }),
      ...(destination.text === undefined ? {} : { destinationText: destination.text }),
      ...(payload.departedAt === undefined
        ? {}
        : { departedAt: new Date(payload.departedAt) }),
      ...(payload.arrivedAt === undefined ? {} : { arrivedAt: new Date(payload.arrivedAt) }),
      ...(payload.distanceKm === undefined ? {} : { distanceKm: payload.distanceKm }),
      ...(payload.loadState === undefined ? {} : { loadState: payload.loadState }),
      ...(payload.passengerCount === undefined
        ? {}
        : { passengerCount: payload.passengerCount }),
      customValues: payload.customValues,
      createdByCommandId: envelope.commandId,
    });

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "movement_leg.recorded",
      entityType: "movement_leg",
      entityId: payload.legId,
      afterState: {
        id: payload.legId,
        workspaceId: ctx.workspaceId,
        activityId: payload.activityId,
        legNo: payload.legNo,
        segmentId: payload.segmentId ?? null,
        originPlaceId: origin.placeId ?? null,
        originText: origin.text ?? null,
        destinationPlaceId: destination.placeId ?? null,
        destinationText: destination.text ?? null,
        departedAt: payload.departedAt ?? null,
        arrivedAt: payload.arrivedAt ?? null,
        distanceKm: payload.distanceKm ?? null,
        loadState: payload.loadState ?? null,
        passengerCount: payload.passengerCount ?? null,
        customValues: payload.customValues,
      },
      changedFields: [
        "id",
        "workspaceId",
        "activityId",
        "legNo",
        "segmentId",
        "originPlaceId",
        "originText",
        "destinationPlaceId",
        "destinationText",
        "departedAt",
        "arrivedAt",
        "distanceKm",
        "loadState",
        "passengerCount",
        "customValues",
      ],
    });

    return { recordId: payload.legId, rowVersion: 1 };
  },
};

/**
 * The branches a reading belongs to by the read side's rule (#58): its
 * vehicle's, and its job's when it was taken during one. Superseding a reading
 * writes to it, so the caller must hold them all. Empty for an unknown id, so
 * the handler answers REFERENCE_NOT_FOUND rather than scope answering 403.
 */
async function readingBranchIds(
  tx: Tx,
  ctx: CommandContext,
  readingId: string,
): Promise<string[]> {
  const [reading] = await tx
    .select({ assetBranchId: assets.branchId, activityBranchId: activities.branchId })
    .from(meterReadings)
    .innerJoin(
      assets,
      and(eq(assets.workspaceId, meterReadings.workspaceId), eq(assets.id, meterReadings.assetId)),
    )
    .leftJoin(
      activities,
      and(
        eq(activities.workspaceId, meterReadings.workspaceId),
        eq(activities.id, meterReadings.activityId),
      ),
    )
    .where(and(eq(meterReadings.workspaceId, ctx.workspaceId), eq(meterReadings.id, readingId)))
    .limit(1);
  if (!reading) return [];
  return reading.activityBranchId === null
    ? [reading.assetBranchId]
    : [reading.assetBranchId, reading.activityBranchId];
}

/**
 * A reading taken when the trip left or arrived is that vehicle's start or end
 * reading on the trip, so closing does not call it missing. The first one
 * stands: a later reading of the same moment stays on the trip as a reading.
 */
async function stampTripReading(tx: Tx, ctx: CommandContext, payload: RecordMeterReadingPayload): Promise<void> {
  if (payload.activityId === undefined || payload.supersedesReadingId !== undefined) return;
  if (payload.source !== "ACTIVITY_START" && payload.source !== "ACTIVITY_END") return;
  const [column, value] =
    payload.source === "ACTIVITY_START"
      ? ([activityAssetSegments.startReadingId, { startReadingId: payload.readingId }] as const)
      : ([activityAssetSegments.endReadingId, { endReadingId: payload.readingId }] as const);
  await tx
    .update(activityAssetSegments)
    .set({ ...value, rowVersion: sql`${activityAssetSegments.rowVersion} + 1` })
    .where(
      and(
        eq(activityAssetSegments.workspaceId, ctx.workspaceId),
        eq(activityAssetSegments.activityId, payload.activityId),
        eq(activityAssetSegments.assetId, payload.assetId),
        inArray(activityAssetSegments.role, ["PRIMARY", "SUBSTITUTE"]),
        isNull(activityAssetSegments.endedAt),
        isNull(column),
      ),
    );
}

/**
 * The job a reading is taken during: open, in the caller's branches, and
 * carrying this vehicle on one of its segments. A reading follows its job's
 * branch (#58), so any other job would file it where the caller has no reach
 * or where the truck never ran. Out of scope and not carrying the truck answer
 * as an unknown activity, so the refusal says nothing about other branches.
 *
 * A planned or cancelled trip carries no vehicle yet, so it is refused for its
 * status first (ADR-0012 §3): the reading waits for start-planned-trip.
 * Before any of that, a driver files readings on their own trips only (#592).
 */
async function loadReadingActivity(
  tx: Tx,
  ctx: CommandContext,
  activityId: string,
  assetId: string,
  origin: CommandOrigin,
): Promise<void> {
  const [activity] = await tx
    .select({
      branchId: activities.branchId,
      status: activities.status,
      carriesAsset: exists(
        tx
          .select({ one: sql`1` })
          .from(activityAssetSegments)
          .where(
            and(
              eq(activityAssetSegments.workspaceId, activities.workspaceId),
              eq(activityAssetSegments.activityId, activities.id),
              eq(activityAssetSegments.assetId, assetId),
            ),
          ),
      ),
    })
    .from(activities)
    .where(and(eq(activities.workspaceId, ctx.workspaceId), eq(activities.id, activityId)))
    .limit(1);
  const notFound = new CommandError(422, "REFERENCE_NOT_FOUND", {
    referenceType: "activity",
    referenceCode: activityId,
  });
  if (!activity || (ctx.branchScope !== "ALL" && !ctx.branchScope.includes(activity.branchId))) {
    throw notFound;
  }
  await assertOwnTrip(tx, ctx, ["DRIVER"], { id: activityId }, origin);
  const notRunning = new CommandError(409, "INVALID_STATE_TRANSITION", {
    entityType: "activity",
    status: activity.status,
  });
  if (activity.status === "PLANNED" || activity.status === "CANCELLED") throw notRunning;
  if (!activity.carriesAsset) throw notFound;
  if (activity.status !== "OPEN") throw notRunning;
}

/**
 * A reading is the vehicle's own fact (#755): the fuel, workshop and problem
 * forms ask for the odometer, so the command belongs to Vehicles and works
 * with Trips off. Only a reading taken on a trip needs Trips on.
 */
const recordMeterReading: CommandDefinition<RecordMeterReadingPayload> = {
  name: "record-meter-reading",
  version: 1,
  module: "ASSETS",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN", "DRIVER"],
  payloadSchema: recordMeterReadingPayload,
  operationalAssetId: (payload) => payload.assetId,

  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const branchIds = [...(await assetBranchIds(tx, ctx, [payload.assetId]))];
      if (payload.supersedesReadingId !== undefined) {
        branchIds.push(...(await readingBranchIds(tx, ctx, payload.supersedesReadingId)));
      }
      return branchIds;
    },
  },

  async execute(tx, ctx, envelope, payload) {
    if (payload.activityId !== undefined) {
      if (!(await isModuleEnabled(tx, ctx.workspaceId, "ACTIVITIES"))) {
        throw new CommandError(403, "MODULE_DISABLED", { module: "ACTIVITIES" });
      }
      await loadReadingActivity(tx, ctx, payload.activityId, payload.assetId, envelope.origin);
    }

    // A correction replaces an observation of the same meter on the same
    // vehicle; anything else answers as an unknown reading.
    if (payload.supersedesReadingId !== undefined) {
      const [original] = await tx
        .select({
          assetId: meterReadings.assetId,
          readingType: meterReadings.readingType,
          supersededById: meterReadings.supersededById,
        })
        .from(meterReadings)
        .where(
          and(
            eq(meterReadings.workspaceId, ctx.workspaceId),
            eq(meterReadings.id, payload.supersedesReadingId),
          ),
        )
        .limit(1);
      if (
        !original ||
        original.assetId !== payload.assetId ||
        original.readingType !== payload.readingType
      ) {
        throw new CommandError(422, "REFERENCE_NOT_FOUND", {
          referenceType: "meter_reading",
          referenceCode: payload.supersedesReadingId,
        });
      }
      if (original.supersededById !== null) {
        throw new CommandError(409, "INVALID_STATE_TRANSITION", {
          entityType: "meter_reading",
          reason: "already superseded",
        });
      }
    }

    // Latest live observation of the same meter — superseded rows are history.
    const [previous] = await tx
      .select({ id: meterReadings.id, value: meterReadings.value })
      .from(meterReadings)
      .where(
        and(
          eq(meterReadings.workspaceId, ctx.workspaceId),
          eq(meterReadings.assetId, payload.assetId),
          eq(meterReadings.readingType, payload.readingType),
          isNull(meterReadings.supersededById),
        ),
      )
      .orderBy(
        desc(meterReadings.observedAt),
        desc(meterReadings.createdAt),
        desc(meterReadings.id),
      )
      .limit(1);

    const warnings: CommandWarningCode[] = [];
    // §3.1: decreases warn, never silently accepted — and never blocked either,
    // because a swapped instrument or a mis-keyed digit is a fact to reconcile,
    // not a submission to refuse (§6).
    if (
      previous !== undefined &&
      payload.supersedesReadingId === undefined &&
      BigInt(payload.value) < previous.value
    ) {
      warnings.push("METER_READING_DECREASED");
    }

    await tx.insert(meterReadings).values({
      id: payload.readingId,
      workspaceId: ctx.workspaceId,
      assetId: payload.assetId,
      readingType: payload.readingType,
      value: BigInt(payload.value),
      observedAt: new Date(payload.observedAt),
      source: payload.source,
      ...(payload.activityId === undefined ? {} : { activityId: payload.activityId }),
      createdByCommandId: envelope.commandId,
    });

    await stampTripReading(tx, ctx, payload);

    if (payload.supersedesReadingId !== undefined) {
      // The original row is never edited beyond this link — the observation it
      // recorded stays exactly as it was written.
      await tx
        .update(meterReadings)
        .set({
          supersededById: payload.readingId,
          supersedeReason: payload.supersedeReason ?? null,
        })
        .where(
          and(
            eq(meterReadings.workspaceId, ctx.workspaceId),
            eq(meterReadings.id, payload.supersedesReadingId),
          ),
        );
    }

    await appendAuditEvent(tx, ctx, envelope, {
      eventType:
        payload.supersedesReadingId === undefined
          ? "meter_reading.recorded"
          : "meter_reading.corrected",
      entityType: "meter_reading",
      entityId: payload.readingId,
      afterState: {
        id: payload.readingId,
        workspaceId: ctx.workspaceId,
        assetId: payload.assetId,
        readingType: payload.readingType,
        value: payload.value,
        observedAt: payload.observedAt,
        source: payload.source,
        activityId: payload.activityId ?? null,
        supersedesReadingId: payload.supersedesReadingId ?? null,
        supersedeReason: payload.supersedeReason ?? null,
      },
      changedFields: [
        "id",
        "workspaceId",
        "assetId",
        "readingType",
        "value",
        "observedAt",
        "source",
        "activityId",
        "supersedesReadingId",
        "supersedeReason",
      ],
    });

    return { recordId: payload.readingId, rowVersion: 1, warnings };
  },
};

registerCommand(recordMovementLeg);
registerCommand(recordMeterReading);
