import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { createWorkOrderPayload, recordMeterReadingPayload, type IssueListItem } from "@routiq/contracts";
import { PinnedField, type CommandFormBack } from "@/components/command-form.js";
import { ChoiceField, MoneyField, NoteField, ReadingField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { PinnedAssetField } from "../assets/PinnedAssetField.js";
import { StillUnderWarrantyNote } from "../assets/warranties/StillUnderWarrantyNote.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { useCommandLabel } from "../commands/labels.js";
import { recordNumberText } from "../lib/record-number.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";
import { OpenOrdersNote } from "./OpenOrdersNote.js";
import { maintenanceQueryKey, useIssues } from "./useMaintenance.js";
import { useWorkshopVehicle } from "./useWorkshopVehicle.js";

type CreateWorkOrderPayload = z.infer<typeof createWorkOrderPayload>;

const NO_PROBLEM = "NONE";

const workOrderValues = z.object({
  assetId: createWorkOrderPayload.shape.assetId,
  description: z.string().trim().min(1).max(500),
  // Required: the approval limit is read against it; 0 means nothing to pay.
  expectedCostMinor: createWorkOrderPayload.shape.expectedCostMinor,
  issueId: z.union([z.literal(NO_PROBLEM), z.uuid()]).optional(),
  odometer: recordMeterReadingPayload.shape.value.optional(),
});
type WorkOrderValues = z.infer<typeof workOrderValues>;

export interface CreateWorkOrderFormProps {
  surface: "dialog" | "panel";
  /** Opened from a problem: that problem and its vehicle are fixed. One just reported has no number here yet. */
  issue?:
    | (Pick<IssueListItem, "id" | "description"> &
        Partial<Pick<IssueListItem, "number">> & {
          asset: Pick<IssueListItem["asset"], "id"> & Partial<IssueListItem["asset"]>;
        })
    | undefined;
  /** Opened from a vehicle: the order is for it alone. */
  pinnedAssetId?: string | undefined;
  pinnedAssetLabel?: string | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/** "This truck needs a repair": which one, what, and how much it should cost. */
export function CreateWorkOrderForm({
  surface,
  issue,
  pinnedAssetId,
  pinnedAssetLabel,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: CreateWorkOrderFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const fixedAssetId = issue?.asset.id ?? pinnedAssetId;

  const [workOrderId] = useState(() => crypto.randomUUID());
  const [intent] = useState(() => createCommandIntent<CreateWorkOrderPayload>(client, "create-work-order", 1));

  async function send({ issueId, odometer, ...values }: WorkOrderValues): Promise<CommandFormSent> {
    const order = await intent.submit({
      workOrderId,
      ...values,
      currency: "XAF",
      ...(issueId === undefined || issueId === NO_PROBLEM ? {} : { issueId }),
    });
    if (!order.ok) return order;
    const reading = await vehicle.sendReading(values.assetId, odometer);
    await queryClient.invalidateQueries({ queryKey: maintenanceQueryKey(session?.workspaceSlug) });
    return {
      ok: true,
      outcome: { ...order.outcome, warnings: [...order.outcome.warnings, ...reading.warnings] },
      extraLines: reading.extraLines,
    };
  }

  const order = useCommandForm(workOrderValues, "create-work-order", 1, {
    defaults: () => ({
      ...(fixedAssetId === undefined ? {} : { assetId: fixedAssetId }),
      ...(issue === undefined ? {} : { issueId: issue.id, description: issue.description }),
    }),
    success: { namespace: "maintenance", message: "workOrderCreated" },
    send,
    next: (values) =>
      values.assetId === undefined || values.expectedCostMinor === undefined
        ? undefined
        : {
            after: "create-work-order",
            assetId: values.assetId,
            amountMinor: values.expectedCostMinor,
            ...(vehicle.offRoad ? { vehicleStops: true } : {}),
          },
    onDone: () => onDone?.(),
    onDismiss,
    client,
  });

  const assetId = order.form.watch("assetId") as string | undefined;
  const vehicle = useWorkshopVehicle(assetId, client);
  // An order answers one problem at most, still open and reported on the same vehicle.
  const problems = useIssues(
    { ...(assetId === undefined ? {} : { assetId }), status: "OPEN", branchId: ALL_BRANCHES },
    { enabled: issue === undefined && assetId !== undefined },
  );
  // A problem chosen for another vehicle would be refused.
  const { setValue, getValues } = order.form;
  useEffect(() => setValue("issueId", issue?.id), [assetId, issue?.id, setValue]);
  const openProblems = (problems.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (problem) => problem.asset.id === assetId,
  );

  // The problem's own words answer "what has to be repaired" until the person writes their own.
  const issueId = order.form.watch("issueId") as string | undefined;
  const chosenWords = openProblems.find((problem) => problem.id === issueId)?.description ?? "";
  const filledWords = useRef("");
  useEffect(() => {
    const written = getValues("description") ?? "";
    if (issue !== undefined || written !== filledWords.current) return;
    filledWords.current = chosenWords;
    if (written !== chosenWords) setValue("description", chosenWords);
  }, [chosenWords, getValues, issue, setValue]);

  return (
    <FormLayout
      kind="quick-entry"
      form={order}
      surface={surface}
      title={label(issue === undefined ? "create-work-order" : { command: "create-work-order", intent: "plan" })}
      pinned={
        fixedAssetId === undefined ? undefined : (
          <>
            <PinnedAssetField assetId={fixedAssetId} label={pinnedAssetLabel ?? issue?.asset.assetCode} />
            {issue?.number !== undefined && (
              <PinnedField label={t("maintenance.fields.issue")}>{recordNumberText(t, "issue", issue.number)}</PinnedField>
            )}
          </>
        )
      }
      back={back}
    >
      {fixedAssetId === undefined && (
        <VehicleField name="assetId" label={t("maintenance.fields.asset")} />
      )}
      {assetId !== undefined && <OpenOrdersNote assetId={assetId} message="maintenance.create.alreadyOpen" />}
      {assetId !== undefined && <StillUnderWarrantyNote assetId={assetId} />}
      <NoteField name="description" label={t("maintenance.create.what")} maxLength={500} />
      <MoneyField
        name="expectedCostMinor"
        label={t("maintenance.fields.expectedCost")}
        help={t("maintenance.create.costHelp")}
      />
      {(vehicle.withReading || openProblems.length > 0) && (
        <FormOptional>
          {issue === undefined && openProblems.length > 0 && (
            <ChoiceField
              name="issueId"
              label={t("maintenance.create.problem")}
              placeholder={t("maintenance.fields.choose")}
              stacked
              options={[
                { value: NO_PROBLEM, label: t("maintenance.create.noProblem") },
                ...openProblems.map((problem) => ({ value: problem.id, label: problem.description })),
              ]}
            />
          )}
          {vehicle.withReading && (
            <ReadingField
              name="odometer"
              label={t("form.group.odometer")}
              readingType="ODOMETER"
              last={vehicle.lastOdometer}
            />
          )}
        </FormOptional>
      )}
    </FormLayout>
  );
}
