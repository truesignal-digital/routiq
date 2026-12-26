import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  activityCrewMember,
  createActivityPayload,
  meterReadingCapture,
  recordMovementLegPayload,
  type CommandResult,
  type TemplateCode,
} from "@routiq/contracts";
import { useCategories } from "@/categories/useCategories.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DateTimeField } from "@/components/form/date-fields.js";
import { ChoiceField, ReadingField } from "@/components/form/fields.js";
import { FormLayout, FormPair } from "@/components/form/form-layout.js";
import { PersonField, VehicleField } from "@/components/form/search-field.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useChosenAsset } from "../assets/useChosenAsset.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { localizedLabel } from "../lib/format.js";
import { localToIso, nowLocal } from "../lib/local-time.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";
import { PlaceField } from "./PlaceField.js";
import { SHEET_TEMPLATE_PRESET, sheetTemplatesFor } from "./sheet-model.js";
import { usePersons } from "./usePersons.js";

type TripPayload = z.input<typeof createActivityPayload>;
type LegPayload = z.input<typeof recordMovementLegPayload>;

const OFF_ROAD = "VEHICLE_GROUNDED";

/** A departure as it is typed. The kinds of trip and of sheet are asked only where there are several. */
function leaveValues(asks: { type: boolean; template: boolean }) {
  const { activityTypeCode, templateCode, primaryAssetId } = createActivityPayload.shape;
  return z
    .object({
      assetId: primaryAssetId,
      templateCode: asks.template ? templateCode : templateCode.optional(),
      activityTypeCode: asks.type ? activityTypeCode : activityTypeCode.optional(),
      origin: recordMovementLegPayload.shape.origin.optional(),
      destination: recordMovementLegPayload.shape.destination.optional(),
      reading: meterReadingCapture.shape.value.optional(),
      startedAt: z.iso.datetime({ local: true }),
      driverId: activityCrewMember.shape.personId.optional(),
    })
    .superRefine(({ origin, destination }, issues) => {
      if ((origin === undefined) === (destination === undefined)) return;
      issues.addIssue({
        code: "custom",
        path: [origin === undefined ? "origin" : "destination"],
        params: { message: "activities.leave.otherPlace" },
      });
    });
}
type LeaveSchema = ReturnType<typeof leaveValues>;
type LeaveValues = z.output<LeaveSchema>;

export interface LeaveFormProps {
  surface: "dialog" | "panel";
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * "A truck is leaving": the trip opens now, with what is known at the gate,
 * and is closed by `ArriveForm`. The route goes as a second command, so a
 * route that is refused never costs the departure.
 */
export function LeaveForm({ surface, client = commandClient, onDone, onDismiss }: LeaveFormProps) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  const isDriver = me?.role === "DRIVER";

  const types = useCategories("ACTIVITY_TYPE").data ?? [];
  const templates: TemplateCode[] = sheetTemplatesFor(me?.enabledPresets).map(
    (template) => SHEET_TEMPLATE_PRESET[template],
  );
  const asksType = types.length > 1;
  const asksTemplate = templates.length > 1;
  const schema = useMemo(
    () => leaveValues({ type: asksType, template: asksTemplate }),
    [asksType, asksTemplate],
  );
  // A driver leaves at the wheel; anyone else says who is.
  const people = usePersons({ active: true, branchId: ALL_BRANCHES });
  const ownPersonId = isDriver
    ? people.data?.items.find((person) => person.loginPrincipalId === me.principalId)?.id
    : undefined;

  // Minted once per opening, so a retry replays the same trip and the same leg.
  const [ids] = useState(() => ({
    activityId: crypto.randomUUID(),
    segmentId: crypto.randomUUID(),
    readingId: crypto.randomUUID(),
    crewId: crypto.randomUUID(),
    legId: crypto.randomUUID(),
  }));
  const tripIntent = useRef<CommandIntent<TripPayload> | undefined>(undefined);
  const legIntent = useRef<CommandIntent<LegPayload> | undefined>(undefined);
  /** Set once the trip exists: from then on only its route is left. */
  const committed = useRef<CommandResult | undefined>(undefined);
  const [locked, setLocked] = useState(false);
  const announced = useRef(false);
  const invalidate = async (...reads: ReadonlyArray<readonly string[]>) => {
    for (const read of reads) {
      await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, ...read] });
    }
  };

  async function send(values: LeaveValues): Promise<CommandFormSent> {
    const { assetId, origin, destination } = values;
    const startedAt = localToIso(values.startedAt);
    let trip = committed.current;
    if (trip === undefined) {
      const activityTypeCode = values.activityTypeCode ?? types[0]?.code;
      const templateCode = values.templateCode ?? templates[0];
      const personId = isDriver ? ownPersonId : values.driverId;
      // Known only from reads that did not arrive: nothing the person can correct in the form.
      if (branchCode === undefined || activityTypeCode === undefined || templateCode === undefined) {
        return { ok: false, code: "NETWORK_ERROR" };
      }
      tripIntent.current ??= createCommandIntent<TripPayload>(client, "create-activity", 1);
      const result = await tripIntent.current.submit({
        activityId: ids.activityId,
        branchCode,
        activityTypeCode,
        templateCode,
        primarySegmentId: ids.segmentId,
        primaryAssetId: assetId,
        startedAt,
        ...(values.reading === undefined
          ? {}
          : {
              startReading: { readingId: ids.readingId, readingType, value: values.reading, observedAt: startedAt },
            }),
        ...(personId === undefined
          ? {}
          : { crew: [{ activityPersonId: ids.crewId, personId, role: "DRIVER" as const }] }),
      });
      if (!result.ok) return result;
      trip = result.outcome;
      committed.current = trip;
      setLocked(true);
      await invalidate(["activities"], ["asset", assetId], ["assets"]);
    }

    let warnings = trip.warnings;
    if (origin !== undefined && destination !== undefined) {
      legIntent.current ??= createCommandIntent<LegPayload>(client, "record-movement-leg", 1);
      const leg = await legIntent.current.submit({
        legId: ids.legId,
        activityId: ids.activityId,
        legNo: 1,
        segmentId: ids.segmentId,
        origin,
        destination,
        departedAt: startedAt,
      });
      if (!leg.ok) return leg;
      warnings = [...warnings, ...leg.outcome.warnings];
      await invalidate(["activities"], ["places"]);
    }
    return {
      ok: true,
      // The confirmation's title already says it.
      outcome: { ...trip, warnings: warnings.filter((code) => code !== OFF_ROAD) },
      extraLines: [
        t("activities.leave.onArrival", {
          action: t("action.button"),
          choice: t(isDriver ? "action.driver.arrive" : "action.choices.arrive"),
        }),
      ],
    };
  }

  const leave = useCommandForm<z.input<LeaveSchema>, LeaveValues>(schema, "create-activity", 1, {
    defaults: () => ({ startedAt: nowLocal() }),
    success: () => ({
      namespace: "activities",
      message: committed.current?.warnings.includes(OFF_ROAD) === true ? "startedOffRoad" : "started",
    }),
    send,
    // A stopped vehicle may still leave (ADR-0012); the form says who puts it back on the road.
    next: ({ assetId: chosen }) =>
      chosen !== undefined && offRoad
        ? { after: "approve-work-order-closure", assetId: chosen, vehicleStops: true }
        : undefined,
    onDone: () => {
      announced.current = true;
      onDone?.();
    },
    onDismiss: () => {
      // Closing after a refused route still leaves a trip on the road; the host has to show it.
      if (committed.current !== undefined && !announced.current) onDone?.();
      onDismiss();
    },
    client,
  });
  const assetId = leave.form.watch("assetId");
  const { branchCode, lastReading, offRoad } = useChosenAsset(assetId);
  const readingType = lastReading?.readingType ?? "ODOMETER";

  return (
    <FormLayout
      kind="record"
      form={leave}
      surface={surface}
      title={label("create-activity")}
      command={locked ? "record-movement-leg" : "create-activity"}
      cancelLabel={locked ? t("commandForm.close") : undefined}
    >
      {locked && leave.formProps.error !== undefined && (
        <p role="status" className="rounded-lg bg-info/10 px-4 py-3 text-sm text-info-foreground">
          {t("activities.leave.routeLeft")}
        </p>
      )}
      {asksTemplate && (
        <ChoiceField
          name="templateCode"
          label={t("activities.record.templateLegend")}
          disabled={locked}
          options={templates.map((code) => ({ value: code, label: t(`assets.form.templates.${code}`) }))}
        />
      )}
      {asksType && (
        <ChoiceField
          name="activityTypeCode"
          label={t("activities.record.activityTypeLabel")}
          placeholder={t("activities.record.chooseActivityType")}
          disabled={locked}
          options={types.map((type) => ({ value: type.code, label: localizedLabel(type, i18n.language) }))}
        />
      )}
      <VehicleField
        name="assetId"
        label={t("activities.record.primaryAssetLabel")}
        placeholder={t("activities.record.chooseAsset")}
        warnOffRoad
        disabled={locked}
      />
      <FormPair pair="from-to">
        <PlaceField name="origin" label={t("activities.actions.legOrigin")} />
        <PlaceField name="destination" label={t("activities.actions.legDestination")} />
      </FormPair>
      <ReadingField
        name="reading"
        label={t("activities.actions.readingValue", { readingType })}
        readingType={readingType}
        last={lastReading?.value}
        disabled={locked}
      />
      <DateTimeField name="startedAt" label={t("activities.record.startedAtLabel")} disabled={locked} />
      {!isDriver && branchCode !== undefined && (
        <PersonField
          name="driverId"
          label={t("activities.leave.driver")}
          branchCode={branchCode}
          disabled={locked}
        />
      )}
    </FormLayout>
  );
}
