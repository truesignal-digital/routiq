import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { addMemberPayload, type MemberBranchScope, type MemberListItem, type UpdateMemberPayload, type UpdatePersonPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { scopedByBranch } from "../auth/me.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { AlsoMove } from "./AlsoMove.js";
import { BranchScopeChoice, isBranchScopeChosen, useBranchScopeLabel, type BranchOption } from "./BranchScopeField.js";
import { IdentityHeader } from "./IdentityHeader.js";
import { memberChangeLines, memberChanges, sameScope } from "./member-changes.js";
import { pickableRoles, scopeWithinActor, type MemberActor } from "./permissions.js";
import { usePeopleRefresh } from "./usePeopleRefresh.js";
import { WhatChanges } from "./WhatChanges.js";

/** The edit as the form holds it. No branch ticked is allowed while editing (#722); the form holds the submit. */
const editMemberValues = z.object({
  displayName: addMemberPayload.shape.displayName,
  role: addMemberPayload.shape.role,
  branchScope: z.union([z.literal("ALL"), z.array(z.uuid())]),
  alsoMove: z.boolean(),
  staffBranchId: z.string().optional(),
});
type EditMemberValues = z.infer<typeof editMemberValues>;

const STAFF_BRANCH = ["staffBranchId"] as const;

export interface MemberBranch extends BranchOption {
  code: string;
}

/**
 * Correct a user's name, change their role, or move them to another branch
 * (update-member-role), at the version on screen. Only what changed is sent,
 * and the form says it in a sentence first. Their staff record takes the
 * corrected name, and a move that leaves its branch offers to take the record
 * along: both then go as one `update-person`, saved together or not at all.
 */
export function EditMemberForm({
  member,
  person,
  branches,
  actor,
  client = commandClient,
  onDismiss,
}: {
  member: MemberListItem;
  /** Their staff record, where the viewer has the staff list; none otherwise. */
  person?: MemberListItem["person"];
  /** The open branches; undefined until they load, which holds the submit. */
  branches: readonly MemberBranch[] | undefined;
  /** Who is acting: decides the roles offered and the branches they may give. */
  actor: MemberActor | undefined;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const refresh = usePeopleRefresh();
  const [intent] = useState(() => createCommandIntent<UpdateMemberPayload>(client, "update-member-role", 3));
  const [both] = useState(() => createCommandIntent<UpdatePersonPayload>(client, "update-person", 1));

  const actorScope: MemberBranchScope = actor?.branchScope ?? "ALL";
  const pickerBranches = useMemo(() => {
    const open = scopedByBranch(actorScope, [...(branches ?? [])], (branch) => branch.id);
    const closed =
      branches === undefined || member.branchScope === "ALL"
        ? []
        : member.branchScope.filter((id) => !branches.some((branch) => branch.id === id));
    return [...open, ...closed.map((id) => ({ id, name: t("users.form.closedBranch") }))];
  }, [actorScope, branches, member.branchScope, t]);

  /** The branches the staff record could follow the login to; none when nothing is to be offered. */
  function staffBranches(scope: MemberBranchScope): MemberBranch[] {
    if (person == null || scope === "ALL" || scope.includes(person.branchId)) return [];
    if (sameScope(scope, member.branchScope)) return [];
    return (branches ?? []).filter(({ id }) => scope.includes(id) && scopeWithinActor(actorScope, [id]));
  }

  /** Where the staff record goes with this edit: a branch, nowhere, or still to be picked. */
  function staffMove(values: Pick<EditMemberValues, "branchScope" | "alsoMove" | "staffBranchId">) {
    const offered = staffBranches(values.branchScope);
    const to = offered.length === 1 ? offered[0] : offered.find(({ id }) => id === values.staffBranchId);
    const wanted = offered.length > 0 && values.alsoMove;
    return { offered, to: wanted ? to : undefined, unpicked: wanted && to === undefined };
  }

  const state = useCommandForm(editMemberValues, "update-member-role", 3, {
    defaults: (): EditMemberValues => ({
      displayName: member.displayName,
      role: member.role,
      branchScope: member.branchScope,
      alsoMove: true,
    }),
    send: (values: EditMemberValues) => {
      const login = { principalId: member.principalId, ...memberChanges(member, values) };
      const { to } = staffMove(values);
      const renamed = login.displayName !== undefined && person != null && scopeWithinActor(actorScope, [person.branchId]);
      return person == null || (to === undefined && !renamed)
        ? intent.submit(login, { expectedVersion: member.rowVersion })
        : both.submit(
            {
              personId: person.id,
              ...(renamed ? { displayName: login.displayName } : {}),
              ...(to === undefined ? {} : { branchCode: to.code }),
              login: { ...login, expectedVersion: member.rowVersion },
            },
            { expectedVersion: person.rowVersion },
          );
    },
    success: (_outcome, values) => ({ namespace: "users", message: "updated", values: { name: values.displayName.trim() } }),
    onDone: () => void refresh(),
    onDismiss,
    client,
  });

  const [displayName = "", role, branchScope, alsoMove, staffBranchId] = state.form.watch([
    "displayName",
    "role",
    "branchScope",
    "alsoMove",
    "staffBranchId",
  ]);
  const edit = { displayName, role, branchScope };
  const changed = Object.keys(memberChanges(member, edit)).length > 0;
  const scopeLabel = useBranchScopeLabel(branches);
  const staff = staffMove({ branchScope, alsoMove, staffBranchId });
  const lines = memberChangeLines(member, edit, { t, language: i18n.language, branches: branches ?? [] });
  if (person != null && staff.to !== undefined) {
    lines.push(
      t("users.changes.staffMove", { name: member.displayName, from: scopeLabel([person.branchId]), to: staff.to.name }),
    );
  }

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
      onReload={refresh}
      alsoRequired={STAFF_BRANCH}
      ready={branches !== undefined && changed && isBranchScopeChosen(branchScope) && !staff.unpicked}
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
      {staff.offered.length > 0 && (
        <AlsoMove
          label={
            staff.offered.length === 1
              ? t("users.alsoMove.staff", { branch: staff.offered[0]!.name })
              : t("users.alsoMove.staffSeveral")
          }
        >
          {staff.offered.length > 1 && (
            <ChoiceField
              name="staffBranchId"
              label={t("users.alsoMove.staffPick")}
              help={staff.unpicked ? t("users.alsoMove.staffPickHint") : undefined}
              options={staff.offered.map(({ id, name }) => ({ value: id, label: name }))}
            />
          )}
        </AlsoMove>
      )}
      {isBranchScopeChosen(edit.branchScope) && <WhatChanges lines={lines} effect={t("users.changes.effect")} />}
    </FormLayout>
  );
}
