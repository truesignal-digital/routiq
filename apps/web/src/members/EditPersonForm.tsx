import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { updatePersonPayload, type PersonListItem, type UpdatePersonPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { IdentityHeader } from "./IdentityHeader.js";
import { WhatChanges } from "./WhatChanges.js";

const PERSON_ROLES = updatePersonPayload.shape.defaultRole.unwrap().unwrap().options;
const NO_ROLE = "NONE";

/** The edit as the form holds it; choices with no value of their own ride as a word. */
const editPersonValues = z.object({
  displayName: updatePersonPayload.shape.displayName.unwrap(),
  phone: updatePersonPayload.shape.phone.unwrap().unwrap().optional(),
  branchId: z.string(),
  personCode: updatePersonPayload.shape.personCode.unwrap().unwrap().optional(),
  defaultRole: z.enum([...PERSON_ROLES, NO_ROLE]),
  active: z.enum(["ACTIVE", "INACTIVE"]),
});
type EditPersonValues = z.infer<typeof editPersonValues>;

export interface PersonBranch {
  id: string;
  code: string;
  name: string;
}

/** Only what differs from the row: what the command is sent. An emptied phone or staff number is cleared. */
function personChanges(
  person: PersonListItem,
  values: Partial<Pick<EditPersonValues, "displayName">> & Omit<EditPersonValues, "displayName">,
  branches: readonly PersonBranch[],
): Omit<UpdatePersonPayload, "personId"> {
  // An emptied field is undefined while editing; the schema refuses it on save.
  const displayName = values.displayName?.trim() ?? "";
  const phone = values.phone?.trim() || null;
  const personCode = values.personCode?.trim() || null;
  const defaultRole = values.defaultRole === NO_ROLE ? null : values.defaultRole;
  const active = values.active === "ACTIVE";
  const movedTo = values.branchId === person.branchId ? undefined : branches.find(({ id }) => id === values.branchId);
  return {
    ...(displayName === person.displayName ? {} : { displayName }),
    ...(phone === (person.phone ?? null) ? {} : { phone }),
    ...(movedTo === undefined ? {} : { branchCode: movedTo.code }),
    ...(personCode === person.personCode ? {} : { personCode }),
    ...(defaultRole === person.defaultRole ? {} : { defaultRole }),
    ...(active === person.active ? {} : { active }),
  };
}

/** Correct one person, or move them to another branch (update-person), at the version on screen. */
export function EditPersonForm({
  person,
  branches,
  homeName,
  client = commandClient,
  onDismiss,
}: {
  person: PersonListItem;
  /** The open branches this actor may give; undefined until they load, which holds the submit. */
  branches: readonly PersonBranch[] | undefined;
  /** The branch they are in now, which may have closed. */
  homeName: string;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [intent] = useState(() => createCommandIntent<UpdatePersonPayload>(client, "update-person", 1));
  const home = branches?.find((branch) => branch.id === person.branchId);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "persons"] });
  const state = useCommandForm(editPersonValues, "update-person", 1, {
    defaults: (): EditPersonValues => ({
      displayName: person.displayName,
      ...(person.phone == null ? {} : { phone: person.phone }),
      branchId: person.branchId,
      ...(person.personCode === null ? {} : { personCode: person.personCode }),
      defaultRole: person.defaultRole ?? NO_ROLE,
      active: person.active ? "ACTIVE" : "INACTIVE",
    }),
    send: async (values: EditPersonValues) => {
      const result = await intent.submit(
        { personId: person.id, ...personChanges(person, values, branches ?? []) },
        { expectedVersion: person.rowVersion },
      );
      if (!result.ok && result.code === "PERSON_CODE_TAKEN") {
        state.form.setError("personCode", { type: "server", message: t("errors.PERSON_CODE_TAKEN") });
      }
      return result;
    },
    success: (_outcome, values) => ({
      namespace: "activities",
      message: "personUpdated",
      values: { name: values.displayName.trim() },
    }),
    onDone: () => void invalidate(),
    onDismiss,
    client,
  });

  const values = state.form.watch();
  const changes = personChanges(person, values, branches ?? []);
  const name = person.displayName;
  const lines = [
    ...(changes.displayName ? [t("users.changes.name", { from: name, to: changes.displayName })] : []),
    ...(changes.branchCode === undefined
      ? []
      : [
          t("users.changes.move", {
            name,
            from: homeName,
            to: branches?.find((branch) => branch.code === changes.branchCode)?.name ?? "",
          }),
        ]),
    ...(changes.active === undefined ? [] : [t(changes.active ? "persons.changes.active" : "persons.changes.inactive", { name })]),
  ];
  const stillSignsIn = changes.active === false && person.loginPrincipalId !== null;

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      title={label("update-person")}
      pinned={
        <IdentityHeader
          name={name}
          line={
            person.defaultRole === null
              ? homeName
              : t("nameMenu.roleLine", { role: t(`persons.roles.${person.defaultRole}`), branch: homeName })
          }
        />
      }
      conflict={{ title: t("users.actions.conflictTitle"), body: t("persons.conflictBody") }}
      onReload={invalidate}
      ready={branches !== undefined && Object.keys(changes).length > 0}
    >
      <TextField
        name="displayName"
        label={t("activities.registerPerson.nameLabel")}
        maxLength={120}
        autoComplete="off"
      />
      <TextField
        name="phone"
        label={t("activities.registerPerson.phoneLabel")}
        placeholder={t("activities.registerPerson.phonePlaceholder")}
        maxLength={40}
        autoComplete="off"
      />
      {branches !== undefined && (branches.length > 1 || home === undefined) && (
        <ChoiceField
          name="branchId"
          label={t("persons.branchLabel")}
          options={[
            ...(home === undefined ? [{ value: person.branchId, label: homeName }] : []),
            ...branches.map((branch) => ({ value: branch.id, label: branch.name })),
          ]}
        />
      )}
      <TextField name="personCode" label={t("persons.columns.personCode")} maxLength={40} autoComplete="off" />
      <ChoiceField
        name="defaultRole"
        label={t("activities.registerPerson.roleLabel")}
        options={[
          { value: NO_ROLE, label: t("persons.noRole") },
          ...PERSON_ROLES.map((role) => ({ value: role, label: t(`persons.roles.${role}`) })),
        ]}
      />
      <ChoiceField
        name="active"
        label={t("persons.columns.active")}
        options={[
          { value: "ACTIVE", label: t("persons.active") },
          { value: "INACTIVE", label: t("persons.inactive") },
        ]}
      />
      {(lines.length > 0 || Object.keys(changes).length === 0) && (
        <WhatChanges lines={lines} effect={stillSignsIn ? t("persons.changes.stillSignsIn") : undefined} />
      )}
    </FormLayout>
  );
}
