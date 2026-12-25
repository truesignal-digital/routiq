import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { recordMeterReadingPayload, reportIssuePayload } from "@routiq/contracts";
import { FormOwnTitle, type CommandFormBack } from "@/components/command-form.js";
import { ChoiceField, FileField, NoteField, ReadingField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { PinnedAssetField } from "../assets/PinnedAssetField.js";
import { canRecordReadings } from "../assets/readings.js";
import { assetDetailQueryOptions } from "../assets/useAssetDetail.js";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { useCategories } from "../categories/useCategories.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { useCommandLabel } from "../commands/labels.js";
import { localizedLabel } from "../lib/format.js";
import { notifyCommandError } from "../lib/notify.js";
import { Note } from "../vehicle/parts.js";
import { CreateWorkOrderForm, type CreateWorkOrderFormProps } from "./CreateWorkOrderForm.js";
import { maintenanceQueryKey } from "./query-key.js";

type ReportIssuePayload = z.infer<typeof reportIssuePayload>;
type ReadingPayload = z.infer<typeof recordMeterReadingPayload>;

/** One problem as the person beside the truck tells it, checked by the two contracts it becomes. */
const problemValues = z.object({
  assetId: reportIssuePayload.shape.assetId,
  description: z.string().trim().min(1).max(500),
  /** The answer that takes the truck off the road: asked in words, never guessed from the kind. */
  canDrive: z.enum(["YES", "NO"]),
  photos: z.array(z.uuid()),
  category: reportIssuePayload.shape.category,
  odometer: recordMeterReadingPayload.shape.value.optional(),
});
type ProblemValues = z.infer<typeof problemValues>;

export interface ReportIssueFormProps {
  surface: "dialog" | "panel";
  /** Opened from a vehicle, the problem is filed against it alone. */
  pinnedAssetId?: string | undefined;
  pinnedAssetLabel?: string | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * "A truck has a problem": the problem first, then the odometer when it was
 * read, as two commands in that order. A refused reading is said under the
 * success and never undoes the problem.
 */
export function ReportIssueForm({
  surface,
  pinnedAssetId,
  pinnedAssetLabel,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: ReportIssueFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  const problemTypes = useCategories("ISSUE_TYPE");
  // A role the reading command refuses (FINANCE, CASHIER) is not offered the field.
  const withReading = canRecordReadings(me?.role, me?.enabledModules);

  // Minted once per opening: a retry replays the same problem and the same
  // reading rather than filing a second one beside it.
  const [ids] = useState(() => ({
    issueId: crypto.randomUUID(),
    readingId: crypto.randomUUID(),
    observedAt: new Date().toISOString(),
  }));
  const [problemIntent] = useState(() => createCommandIntent<ReportIssuePayload>(client, "report-issue", 1));
  const [readingIntent] = useState(() => createCommandIntent<ReadingPayload>(client, "record-meter-reading", 1));

  async function send(values: ProblemValues): Promise<CommandFormSent> {
    const problem = await problemIntent.submit(
      {
        issueId: ids.issueId,
        assetId: values.assetId,
        description: values.description,
        safetyCritical: values.canDrive === "NO",
        ...(values.category === undefined ? {} : { category: values.category }),
      },
      values.photos.length > 0 ? { sourceArtifactIds: values.photos } : {},
    );
    if (!problem.ok) return problem;
    const reading =
      values.odometer === undefined
        ? undefined
        : await readingIntent.submit({
            readingId: ids.readingId,
            assetId: values.assetId,
            readingType: "ODOMETER",
            value: values.odometer,
            observedAt: ids.observedAt,
            source: "MANUAL",
          });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: maintenanceQueryKey(session?.workspaceSlug) }),
      queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "asset", values.assetId] }),
    ]);
    if (reading === undefined) return { ok: true, outcome: problem.outcome };
    if (!reading.ok) {
      notifyCommandError("maintenance", reading.code);
      return { ok: true, outcome: problem.outcome };
    }
    return {
      ok: true,
      outcome: { ...problem.outcome, warnings: [...problem.outcome.warnings, ...reading.outcome.warnings] },
      extraLines: [t("vehicle.forms.fuel.readingSaved")],
    };
  }

  // Whoever plans the repair goes straight on to it: a report alone starts nothing.
  const [planning, setPlanning] = useState<CreateWorkOrderFormProps["issue"]>();

  const problem = useCommandForm(problemValues, "report-issue", 1, {
    defaults: () => ({ photos: [], ...(pinnedAssetId === undefined ? {} : { assetId: pinnedAssetId }) }),
    success: { namespace: "maintenance", message: "issueReported" },
    send,
    next: (values) =>
      values.assetId === undefined
        ? undefined
        : { after: "report-issue", assetId: values.assetId, vehicleStops: values.canDrive === "NO" },
    followUp: (steps, { assetId, description }) =>
      steps.some((step) => step.kind === "PLAN_REPAIR" && step.people.some((person) => person.isYou))
        ? {
            label: label({ command: "create-work-order", intent: "plan" }),
            onClick: () => setPlanning({ id: ids.issueId, description, asset: { id: assetId } }),
          }
        : undefined,
    onDone: () => onDone?.(),
    onDismiss,
    client,
  });

  const assetId = problem.form.watch("assetId") as string | undefined;
  const detail = useQuery({
    ...assetDetailQueryOptions(session?.workspaceSlug, assetId ?? ""),
    enabled: assetId !== undefined && session?.workspaceSlug !== undefined,
  });
  const lastReading = detail.data?.lastReading;
  const availability = detail.data?.availability;

  if (planning !== undefined) {
    return (
      <FormOwnTitle>
        <CreateWorkOrderForm
          surface={surface}
          issue={planning}
          pinnedAssetLabel={pinnedAssetLabel}
          client={client}
          back={back}
          onDone={onDone}
          onDismiss={onDismiss}
        />
      </FormOwnTitle>
    );
  }

  return (
    <FormLayout
      kind="quick-entry"
      form={problem}
      surface={surface}
      title={label("report-issue")}
      pinned={
        pinnedAssetId === undefined ? undefined : (
          <PinnedAssetField assetId={pinnedAssetId} label={pinnedAssetLabel} />
        )
      }
      back={back}
    >
      {pinnedAssetId === undefined && <VehicleField name="assetId" label={t("maintenance.fields.asset")} />}
      {availability?.state === "GROUNDED" && (
        <Note tone="warning">{t("maintenance.report.alreadyStopped", { problem: availability.issue.description })}</Note>
      )}
      <NoteField name="description" label={t("maintenance.report.what")} maxLength={500} />
      <ChoiceField
        name="canDrive"
        label={t("maintenance.report.canDrive")}
        help={t("maintenance.report.canDriveHint")}
        options={[
          { value: "YES", label: t("maintenance.report.yes") },
          { value: "NO", label: t("maintenance.report.no") },
        ]}
      />
      <FileField name="photos" label={t("maintenance.report.photo")} camera />
      <FormOptional>
        <ChoiceField
          name="category"
          label={t("maintenance.report.category")}
          placeholder={t("maintenance.fields.choose")}
          options={(problemTypes.data ?? []).map((type) => ({ value: type.code, label: localizedLabel(type) }))}
        />
        {withReading && (
          <ReadingField
            name="odometer"
            label={t("form.group.odometer")}
            readingType="ODOMETER"
            last={lastReading?.readingType === "ODOMETER" ? lastReading.value : undefined}
          />
        )}
      </FormOptional>
    </FormLayout>
  );
}
