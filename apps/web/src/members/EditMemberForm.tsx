import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { addMemberPayload, type MemberBranchScope, type MemberListItem, type UpdateMemberPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { scopedByBranch } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { BranchScopeChoice, isBranchScopeChosen, useBranchScopeLabel, type BranchOption } from "./BranchScopeField.js";
import { IdentityHeader } from "./IdentityHeader.js";
import { memberChangeLines, memberChanges } from "./member-changes.js";
import { pickableRoles, type MemberActor } from "./permissions.js";
import { WhatChanges } from "./WhatChanges.js";

/** The edit as the form holds it. No branch ticked is allowed while editing (#722); the form holds the submit. */
const editMemberValues = z.object({
  displayName: addMemberPayload.shape.displayName,
  role: addMemberPayload.shape.role,
  branchScope: z.union([z.literal("ALL"), z.array(z.uuid())]),
});
type EditMemberValues = z.infer<typeof editMemberValues>;

/**
 * Correct a user's name, change their role, or move them to another branch
 * (update-member-role), at the version on screen. Only what changed is sent,
 * and the form says it in a sentence first.
 */
export function EditMemberForm({
  member,
  branches,
  actor,
  client = commandClient,
  onDismiss,
}: {
  member: MemberListItem;
  /** The open branches; undefined until they load, which holds the submit. */
  branches: readonly BranchOption[] | undefined;
  /** Who is acting: decides the roles offered and the branches they may give. */
  actor: MemberActor | undefined;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [intent] = useState(() => createCommandIntent<UpdateMemberPayload>(client, "update-member-role", 3));

  const actorScope: MemberBranchScope = actor?.branchScope ?? "ALL";
  const pickerBranches = useMemo(() => {
    const open = scopedByBranch(actorScope, [...(branches ?? [])], (branch) => branch.id);
    const closed =
      branches === undefined || member.branchScope === "ALL"
        ? []
        : member.branchScope.filter((id) => !branches.some((branch) => branch.id === id));
    return [...open, ...closed.map((id) => ({ id, name: t("users.form.closedBranch") }))];
  }, [actorScope, branches, member.branchScope, t]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "members"] });
  const state = useCommandForm(editMemberValues, "update-member-role", 3, {
    defaults: (): EditMemberValues => ({
      displayName: member.displayName,
      role: member.role,
      branchScope: member.branchScope,
    }),
    send: (values: EditMemberValues) =>
      intent.submit(
        { principalId: member.principalId, ...memberChanges(member, values) },
        { expectedVersion: member.rowVersion },
      ),
    success: (_outcome, values) => ({ namespace: "users", message: "updated", values: { name: values.displayName.trim() } }),
    onDone: () => {
      // A person's row names their login, so a new name shows there too.
      void queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "persons"] });
      void invalidate();
    },
    onDismiss,
    client,
  });

  const [displayName = "", role, branchScope] = state.form.watch(["displayName", "role", "branchScope"]);
  const edit = { displayName, role, branchScope };
  const changed = Object.keys(memberChanges(member, edit)).length > 0;
  const scopeLabel = useBranchScopeLabel(branches);

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      title={label("update-member-role")}
      pinned={
        <IdentityHeader
          name={member.displayName}
          line={t("nameMenu.roleLine", { role: t(`users.roles.${member.role}`), branch: scopeLabel(member.branchScope) })}
        />
      }
      conflict={{ title: t("users.actions.conflictTitle"), body: t("users.actions.conflictBody") }}
      onReload={invalidate}
      ready={branches !== undefined && changed && isBranchScopeChosen(branchScope)}
    >
      <TextField name="displayName" label={t("users.form.displayName")} maxLength={120} autoComplete="off" />
      <ChoiceField
        name="role"
        label={t("users.form.role")}
        options={pickableRoles(actor).map((value) => ({ value, label: t(`users.roles.${value}`) }))}
      />
      <BranchScopeChoice
        name="branchScope"
        label={t("users.form.branchScope")}
        branches={pickerBranches}
        allowAll={actorScope === "ALL"}
      />
      {isBranchScopeChosen(edit.branchScope) && (
        <WhatChanges
          lines={memberChangeLines(member, edit, { t, language: i18n.language, branches: branches ?? [] })}
          effect={t("users.changes.effect")}
        />
      )}
    </FormLayout>
  );
}
