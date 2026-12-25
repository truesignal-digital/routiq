import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  closeActivityPayload,
  meterReadingCapture,
  recordMeterReadingPayload,
  type ActivityDetail,
  type CommandResult,
} from "@routiq/contracts";
import { useCommandLabel, type CommandLabelRef } from "@/commands/labels.js";
import { DateTimeField } from "@/components/form/date-fields.js";
import { NoteField, ReadingField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useChosenAsset } from "../assets/useChosenAsset.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { formatDateTime } from "../lib/format.js";
import { localToIso, nowLocal } from "../lib/local-time.js";

type ReadingPayload = z.input<typeof recordMeterReadingPayload>;
type ClosePayload = z.input<typeof closeActivityPayload>;

/** An arrival as it is typed: the time is asked for unless the trip already has one. */
function closeValues(startedAt: string | null, asksArrival: boolean) {
  const arrival = z.iso.datetime({ local: true });
  return z
    .object({
      endedAt: asksArrival ? arrival : arrival.optional(),
      reading: meterReadingCapture.shape.value.optional(),
      note: closeActivityPayload.shape.note,
    })
    .superRefine(({ endedAt }, issues) => {
      if (endedAt === undefined || startedAt === null || new Date(localToIso(endedAt)) >= new Date(startedAt)) return;
      issues.addIssue({
        code: "custom",
        path: ["endedAt"],
        params: { message: "activities.record.endBeforeStart" },
      });
    });
}
type CloseSchema = ReturnType<typeof closeValues>;
type CloseValues = z.output<CloseSchema>;

/** The vehicle still on the trip: the one it left with, or the one that took over. */
function runningVehicle(activity: ActivityDetail): string | undefined {
  return activity.segments.find(
    (segment) => segment.endedAt === null && (segment.role === "PRIMARY" || segment.role === "SUBSTITUTE"),
  )?.assetId;
}

export interface CloseTripFormProps {
  activity: ActivityDetail;
  /** "I arrived": closing under the words of the person at the gate, with the time already filled in. */
  arriving?: boolean | undefined;
  /** Which trip, where the page behind does not say it. */
  pinned?: ReactNode | undefined;
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Ends a trip: when it arrived and what the dashboard says. The kilometres go
 * first, because a closed trip takes no more readings; a retry after a refused
 * close sends only the close.
 */
export function CloseTripForm({
  activity,
  arriving = false,
  pinned,
  surface = "dialog",
  client = commandClient,
  onDone,
  onDismiss,
}: CloseTripFormProps) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const isDriver = useMeContext()?.role === "DRIVER";
  const command: CommandLabelRef = arriving ? { command: "close-activity", intent: "arrive" } : "close-activity";

  const asksArrival = activity.endedAt === null;
  const schema = useMemo(() => closeValues(activity.startedAt, asksArrival), [activity.startedAt, asksArrival]);
  const assetId = runningVehicle(activity);
  const { lastReading } = useChosenAsset(assetId);
  const readingType = lastReading?.readingType ?? "ODOMETER";
  const asksReading =
    assetId !== undefined &&
    !activity.readings.some(
      (reading) =>
        reading.assetId === assetId && reading.source === "ACTIVITY_END" && reading.supersededById === null,
    );

  const [readingId] = useState(() => crypto.randomUUID());
  const readingIntent = useRef<CommandIntent<ReadingPayload> | undefined>(undefined);
  const closeIntent = useRef<CommandIntent<ClosePayload> | undefined>(undefined);
  /** Set once the kilometres are saved, with what the server said about them. */
  const saved = useRef<{ warnings: CommandResult["warnings"] } | undefined>(undefined);
  const [locked, setLocked] = useState(false);

  const invalidate = async () => {
    const reads = [["activities"], ["assets"], ...(assetId === undefined ? [] : [["asset", assetId]])];
    for (const read of reads) {
      await queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, ...read] });
    }
  };

  async function send(values: CloseValues): Promise<CommandFormSent> {
    const endedAt = values.endedAt === undefined ? undefined : localToIso(values.endedAt);
    if (values.reading !== undefined && assetId !== undefined && saved.current === undefined) {
      readingIntent.current ??= createCommandIntent<ReadingPayload>(client, "record-meter-reading", 1);
      const reading = await readingIntent.current.submit({
        readingId,
        assetId,
        readingType,
        value: values.reading,
        observedAt: endedAt ?? activity.endedAt ?? localToIso(nowLocal()),
        source: "ACTIVITY_END",
        activityId: activity.id,
      });
      if (!reading.ok) return reading;
      saved.current = { warnings: reading.outcome.warnings };
      setLocked(true);
    }

    closeIntent.current ??= createCommandIntent<ClosePayload>(client, "close-activity", 1);
    const closed = await closeIntent.current.submit(
      {
        activityId: activity.id,
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(values.note === undefined ? {} : { note: values.note }),
      },
      { expectedVersion: activity.rowVersion },
    );
    if (!closed.ok) return closed;
    await invalidate();
    // A driver never sees what a trip earned, so its absence is not theirs to hear about.
    const warnings = closed.outcome.warnings.filter((code) => !isDriver || code !== "ACTIVITY_NO_REVENUE");
    return {
      ok: true,
      outcome: { ...closed.outcome, warnings: [...(saved.current?.warnings ?? []), ...warnings] },
    };
  }

  const close = useCommandForm<z.input<CloseSchema>, CloseValues>(schema, "close-activity", 1, {
    defaults: () => (arriving && asksArrival ? { endedAt: nowLocal() } : {}),
    success: { namespace: "activities", message: "closed" },
    send,
    onDone,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={close}
      surface={surface}
      title={label(command)}
      description={t(
        asksReading && readingType === "ODOMETER" ? "activities.actions.closeWithoutKm" : "activities.actions.closeHint",
      )}
      command={command}
      pinned={pinned}
      onReload={async () => {
        await invalidate();
        onDismiss();
      }}
    >
      <DateTimeField
        name="endedAt"
        label={t("activities.actions.endedAt")}
        help={
          asksArrival
            ? undefined
            : t("activities.actions.endedAtNoted", { date: formatDateTime(activity.endedAt, i18n.language) })
        }
      />
      {asksReading && (
        <ReadingField
          name="reading"
          label={t("activities.actions.readingValue", { readingType })}
          readingType={readingType}
          last={lastReading?.value}
          disabled={locked}
        />
      )}
      <NoteField name="note" label={t("activities.actions.note")} maxLength={500} />
    </FormLayout>
  );
}
