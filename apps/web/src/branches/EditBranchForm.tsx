import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { updateBranchPayload, type BranchListItem, type UpdateBranchPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { BranchCode } from "./BranchCode.js";
import { BRANCH_TIMEZONES } from "./timezones.js";
import { useInvalidateBranches } from "./useBranches.js";

const editBranchValues = z.object({
  name: updateBranchPayload.shape.name.unwrap(),
  timezone: updateBranchPayload.shape.timezone.unwrap(),
});
type EditBranchValues = z.infer<typeof editBranchValues>;

/** Correct a branch's name or time zone (rename-branch), at the version on screen. Only what changed is sent. */
export function EditBranchForm({
  branch,
  client = commandClient,
  onDismiss,
}: {
  branch: BranchListItem;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const invalidate = useInvalidateBranches();
  const [intent] = useState(() => createCommandIntent<UpdateBranchPayload>(client, "rename-branch", 2));

  const state = useCommandForm(editBranchValues, "rename-branch", 2, {
    defaults: (): EditBranchValues => ({ name: branch.name, timezone: branch.timezone }),
    send: async (values: EditBranchValues) => {
      const name = values.name.trim();
      const result = await intent.submit(
        {
          branchId: branch.id,
          ...(name === branch.name ? {} : { name }),
          ...(values.timezone === branch.timezone ? {} : { timezone: values.timezone }),
        },
        { expectedVersion: branch.rowVersion },
      );
      if (!result.ok && result.code === "DUPLICATE_BRANCH_NAME") {
        state.form.setError("name", { type: "server", message: t("errors.DUPLICATE_BRANCH_NAME") });
      }
      return result;
    },
    success: (_outcome, values) => ({ namespace: "branches", message: "updated", values: { name: values.name.trim() } }),
    onDone: () => void invalidate(),
    onDismiss,
    client,
  });

  const [name = "", timezone] = state.form.watch(["name", "timezone"]);
  const zones: readonly string[] = BRANCH_TIMEZONES;

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      title={label("rename-branch")}
      pinned={<BranchCode code={branch.code} />}
      conflict={{ title: t("branches.actions.conflictTitle"), body: t("branches.actions.conflictBody") }}
      onReload={invalidate}
      ready={name.trim() !== branch.name || timezone !== branch.timezone}
    >
      <TextField name="name" label={t("branches.form.name")} maxLength={120} autoComplete="off" />
      <ChoiceField
        name="timezone"
        label={t("branches.form.timezone")}
        options={[...(zones.includes(branch.timezone) ? [] : [branch.timezone]), ...zones].map((zone) => ({
          value: zone,
          label: zone,
        }))}
      />
    </FormLayout>
  );
}
