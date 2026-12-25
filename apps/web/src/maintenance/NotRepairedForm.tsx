import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { rejectWorkOrderCompletionPayload, reportRepairNotFixedPayload } from "@routiq/contracts";
import type { CommandFormBack, CommandSurface } from "@/components/command-form.js";
import { ChoiceField, FileField, NoteField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { useCommandLabel } from "../commands/labels.js";
import { maintenanceQueryKey } from "./query-key.js";
import { useWorkshopVehicle } from "./useWorkshopVehicle.js";

type SentBackPayload = z.infer<typeof reportRepairNotFixedPayload> | z.infer<typeof rejectWorkOrderCompletionPayload>;

const whatIsWrong = z.object({
  reason: reportRepairNotFixedPayload.shape.reason,
  photos: z.array(z.uuid()),
  canDrive: z.enum(["YES", "NO"]).optional(),
});
type WhatIsWrong = z.infer<typeof whatIsWrong>;

/** Asked while the vehicle is on the road, and then never guessed. */
const onTheRoad = whatIsWrong.extend({ canDrive: z.enum(["YES", "NO"]) });

export interface NotRepairedFormProps {
  surface: CommandSurface;
  workOrder: { id: string; assetId: string; rowVersion: number };
  /** A manager refusing a repair that waits for their yes, rather than anyone saying a finished one did not hold. */
  refusal: boolean;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/** "It isn't fixed" (#764, #885): the same short form for the manager who refuses and the driver who reports. */
export function NotRepairedForm({
  surface,
  workOrder,
  refusal,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: NotRepairedFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const { checking, offRoad } = useWorkshopVehicle(workOrder.assetId, client);
  const command = refusal ? "reject-work-order-completion" : "report-repair-not-fixed";
  const [newIssueId] = useState(() => crypto.randomUUID());
  const [intent] = useState(() => createCommandIntent<SentBackPayload>(client, command, refusal ? 2 : 1));

  async function send({ reason, photos, canDrive }: WhatIsWrong): Promise<CommandFormSent> {
    const result = await intent.submit(
      {
        workOrderId: workOrder.id,
        reason,
        ...(offRoad || canDrive === undefined ? {} : { safetyCritical: canDrive === "NO" }),
        newIssueId,
      },
      {
        ...(refusal ? { expectedVersion: workOrder.rowVersion } : {}),
        ...(photos.length === 0 ? {} : { sourceArtifactIds: photos }),
      },
    );
    if (!result.ok) return result;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: maintenanceQueryKey(session?.workspaceSlug) }),
      queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "asset", workOrder.assetId] }),
    ]);
    return { ok: true, outcome: result.outcome };
  }

  const form = useCommandForm<WhatIsWrong, WhatIsWrong>(offRoad ? whatIsWrong : onTheRoad, command, refusal ? 2 : 1, {
    defaults: () => ({ photos: [] }),
    success: { namespace: "maintenance", message: refusal ? "completionRejected" : "repairNotFixed" },
    send,
    onDone: () => onDone?.(),
    onDismiss,
    client,
  });

  return (
    <FormLayout kind="quick-entry" form={form} surface={surface === "page" ? undefined : surface} title={label(command)} back={back}>
      <NoteField name="reason" label={t("maintenance.sentBack.reason")} maxLength={500} />
      <FileField name="photos" label={t("maintenance.sentBack.photo")} camera />
      {!checking && !offRoad && (
        <ChoiceField
          name="canDrive"
          label={t("maintenance.report.canDrive")}
          help={t("maintenance.report.canDriveHint")}
          options={[
            { value: "YES", label: t("maintenance.report.yes") },
            { value: "NO", label: t("maintenance.report.no") },
          ]}
        />
      )}
    </FormLayout>
  );
}
