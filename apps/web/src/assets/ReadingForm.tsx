import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { recordMeterReadingPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { DateTimeField } from "@/components/form/date-fields.js";
import { ChoiceField, ReadingField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { PinnedAssetField } from "./PinnedAssetField.js";
import { useChosenAsset } from "./useChosenAsset.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { localToIso, nowLocal } from "../lib/local-time.js";
import { READING_TYPES } from "./readings.js";

type ReadingPayload = z.infer<typeof recordMeterReadingPayload>;
type ReadingType = (typeof READING_TYPES)[number];

/** One reading as it is typed; the clock and the meter's own unit are added on sending. */
const readingValues = z.object({
  assetId: recordMeterReadingPayload.shape.assetId,
  value: recordMeterReadingPayload.shape.value,
  observedAt: z.iso.datetime({ local: true }),
  /** Unset, it is the unit the vehicle's meter was last read in. */
  readingType: z.enum(READING_TYPES).optional(),
});
type ReadingValues = z.infer<typeof readingValues>;

/** One asset a trip's reading may be taken on. */
export interface ReadingAssetChoice {
  assetId: string;
  assetCode: string;
}

/** The meter's last known value, shown so a typo stands out before it is sent. */
export interface LastReading {
  readingType: ReadingType;
  value: number;
}

/**
 * Which asset the reading is on: the one vehicle the form was opened from, one
 * of a trip's trucks, or, with neither, any vehicle picked in the form.
 */
export type ReadingTarget =
  | { assets?: readonly ReadingAssetChoice[] | undefined }
  | { pinnedAssetId: string; pinnedAssetLabel?: string | undefined };

export type ReadingFormProps = ReadingTarget & {
  surface: "dialog" | "panel";
  /** The trip the reading belongs to; a standalone reading has none. */
  activityId?: string | undefined;
  lastReading?: LastReading | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
};

/**
 * A manual meter reading, during a trip or on its own. A reading stays as it
 * was captured: one below the last is kept and flagged, never refused.
 */
export function ReadingForm(props: ReadingFormProps) {
  const { surface, activityId, back, onDone, onDismiss } = props;
  const client = props.client ?? commandClient;
  const pinnedAssetId = "pinnedAssetId" in props ? props.pinnedAssetId : undefined;
  const choices = "assets" in props ? props.assets : undefined;
  const asksVehicle = pinnedAssetId === undefined && choices === undefined;

  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();

  const [readingId] = useState(() => crypto.randomUUID());
  const [intent] = useState(() => createCommandIntent<ReadingPayload>(client, "record-meter-reading", 1));

  async function send(values: ReadingValues): Promise<CommandFormSent> {
    const result = await intent.submit({
      readingId,
      assetId: values.assetId,
      readingType: values.readingType ?? meterUnit,
      value: values.value,
      observedAt: localToIso(values.observedAt),
      source: "MANUAL",
      ...(activityId === undefined ? {} : { activityId }),
    });
    if (!result.ok) return result;
    // Every activity read, and the vehicle's own, whose last reading just moved.
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "activities"] });
    await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "asset", values.assetId] });
    return result;
  }

  const reading = useCommandForm(readingValues, "record-meter-reading", 1, {
    defaults: (): Partial<ReadingValues> => {
      const assetId = pinnedAssetId ?? choices?.[0]?.assetId;
      return { observedAt: nowLocal(), ...(assetId === undefined ? {} : { assetId }) };
    },
    success: { namespace: "activities", message: "readingRecorded" },
    send,
    onDone: () => onDone?.(),
    onDismiss,
    client,
  });
  const { assetId, value, readingType }: Partial<ReadingValues> = reading.form.watch();
  const picked = useChosenAsset(asksVehicle ? assetId : undefined);
  const lastReading = asksVehicle ? picked.lastReading : props.lastReading;
  const meterUnit = lastReading?.readingType ?? "ODOMETER";
  const unit = readingType ?? meterUnit;

  return (
    <FormLayout
      kind="quick-entry"
      form={reading}
      surface={surface}
      title={label("record-meter-reading")}
      description={t("activities.actions.addReadingHint")}
      pinned={
        pinnedAssetId === undefined ? undefined : (
          <PinnedAssetField
            assetId={pinnedAssetId}
            label={"pinnedAssetLabel" in props ? props.pinnedAssetLabel : undefined}
          />
        )
      }
      back={back}
      // A trip's reading waits for its value, as the trip page's other forms do.
      ready={choices === undefined || value !== undefined}
    >
      {asksVehicle && <VehicleField name="assetId" label={t("vehicle.forms.pinnedVehicle")} />}
      {choices !== undefined && (
        <ChoiceField
          name="assetId"
          label={t("activities.actions.readingAsset")}
          options={choices.map((asset) => ({ value: asset.assetId, label: asset.assetCode }))}
        />
      )}
      <ReadingField
        name="value"
        label={t("activities.actions.readingValue", { readingType: unit })}
        readingType={unit}
        last={lastReading?.readingType === unit ? lastReading.value : undefined}
      />
      <DateTimeField name="observedAt" label={t("activities.actions.readingObservedAt")} />
      <FormOptional>
        <ChoiceField
          name="readingType"
          label={t("activities.actions.readingType")}
          options={READING_TYPES.map((type) => ({ value: type, label: t(`activities.record.readings.types.${type}`) }))}
        />
      </FormOptional>
    </FormLayout>
  );
}
