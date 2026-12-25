import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { updatePersonPayload, type MemberBranchScope, type PersonListItem, type UpdatePersonPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { AlsoMove } from "./AlsoMove.js";
import { IdentityHeader } from "./IdentityHeader.js";
import { scopeInWords } from "./member-changes.js";
import { canEditMemberRole, scopeWithinActor, type MemberActor } from "./permissions.js";
import { usePeopleRefresh } from "./usePeopleRefresh.js";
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
  alsoMove: z.boolean(),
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
  values: Partial<Pick<EditPersonValues, "displayName">> & Omit<EditPersonValues, "displayName" | "alsoMove">,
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

/** Their login, when this actor may change it. */
function ownedLogin(person: PersonListItem, actor: MemberActor | undefined) {
  const { login, loginPrincipalId } = person;
  if (login == null || loginPrincipalId === null) return undefined;
  const may = canEditMemberRole(actor, { principalId: loginPrincipalId, role: login.role, branchScope: login.branchScope });
  return may ? { ...login, principalId: loginPrincipalId } : undefined;
}

/**
 * The branches their login would have after following them to `branchId`: the
 * new branch in place of the one they leave, the others kept. Undefined when
 * there is nothing to offer, or this actor may not change that login.
 */
function followingScope(
  person: PersonListItem,
  { branchId, active }: Pick<EditPersonValues, "branchId" | "active">,
  actor: MemberActor | undefined,
): Exclude<MemberBranchScope, "ALL"> | undefined {
  const login = ownedLogin(person, actor);
  if (branchId === person.branchId || active === "INACTIVE" || login === undefined || !login.active) return undefined;
  if (login.branchScope === "ALL" || login.branchScope.includes(branchId)) return undefined;
  const scope = [...login.branchScope.filter((id) => id !== person.branchId), branchId];
  return actor !== undefined && scopeWithinActor(actor.branchScope, scope) ? scope : undefined;
}

/**
 * Correct one person, or move them to another branch (update-person), at the
 * version on screen. Their login takes the corrected name and is switched off
 * when they leave (ADR-0010); a move it does not cover offers to move the
 * access too. All of it goes in the same command: both are saved or neither.
 */
export function EditPersonForm({
  person,
  branches,
  homeName,
  actor,
  client = commandClient,
  onDismiss,
}: {
  person: PersonListItem;
  /** The open branches this actor may give; undefined until they load, which holds the submit. */
  branches: readonly PersonBranch[] | undefined;
  /** The branch they are in now, which may have closed. */
  homeName: string;
  /** Who is acting: decides whether their app access may move with them. */
  actor?: MemberActor | undefined;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const refresh = usePeopleRefresh();
  const [intent] = useState(() => createCommandIntent<UpdatePersonPayload>(client, "update-person", 1));
  const home = branches?.find((branch) => branch.id === person.branchId);

  /** The login's side of the edit: the name, the way out, and the move while it is ticked. */
  function loginChanges(
    values: Partial<Pick<EditPersonValues, "displayName">> & Pick<EditPersonValues, "branchId" | "active" | "alsoMove">,
  ): Pick<UpdatePersonPayload, "login"> {
    const login = ownedLogin(person, actor);
    if (login === undefined) return {};
    const displayName = values.displayName?.trim() ?? "";
    const branchScope = values.alsoMove ? followingScope(person, values, actor) : undefined;
    const changes = {
      ...(displayName === "" || displayName === person.displayName || displayName === login.displayName ? {} : { displayName }),
      ...(branchScope === undefined ? {} : { branchScope }),
      ...(person.active && login.active && values.active === "INACTIVE" ? { active: false as const } : {}),
    };
    if (Object.keys(changes).length === 0) return {};
    return { login: { principalId: login.principalId, ...changes, expectedVersion: login.rowVersion } };
  }

  const state = useCommandForm(editPersonValues, "update-person", 1, {
    defaults: (): EditPersonValues => ({
      displayName: person.displayName,
      ...(person.phone == null ? {} : { phone: person.phone }),
      branchId: person.branchId,
      ...(person.personCode === null ? {} : { personCode: person.personCode }),
      defaultRole: person.defaultRole ?? NO_ROLE,
      active: person.active ? "ACTIVE" : "INACTIVE",
      alsoMove: true,
    }),
    send: async (values: EditPersonValues) => {
      const result = await intent.submit(
        { personId: person.id, ...personChanges(person, values, branches ?? []), ...loginChanges(values) },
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
    onDone: () => void refresh(),
    onDismiss,
    client,
  });

  const values = state.form.watch();
  const changes = personChanges(person, values, branches ?? []);
  const name = person.displayName;
  const wording = { t, language: i18n.language, branches: branches ?? [] };
  const offeredScope = followingScope(person, values, actor);
  const login = loginChanges(values).login;
  const accessTo = login?.branchScope;
  /** Someone else has to change their login: say what stays as it was. */
  const outOfReach = person.loginPrincipalId !== null && person.login?.active !== false && ownedLogin(person, actor) === undefined;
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
    ...(accessTo === undefined || person.login == null
      ? []
      : [
          t("users.changes.accessMove", {
            from: scopeInWords(person.login.branchScope, wording),
            to: scopeInWords(accessTo, wording),
          }),
        ]),
    ...(changes.active === undefined ? [] : [t(changes.active ? "persons.changes.active" : "persons.changes.inactive", { name })]),
    ...(login?.active === false ? [t("persons.changes.loginOff")] : []),
  ];
  const effects = [
    ...(outOfReach && changes.displayName ? [t("persons.changes.loginKeepsName")] : []),
    ...(outOfReach && changes.active === false ? [t("persons.changes.stillSignsIn")] : []),
    ...(changes.active === true && person.login?.active === false ? [t("persons.changes.loginStaysOff")] : []),
    ...(accessTo === undefined ? [] : [t("users.changes.effect")]),
  ];
  const effect = effects.length === 0 ? undefined : effects.join(" ");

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
      onReload={refresh}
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
      {offeredScope !== undefined && (
        <AlsoMove label={t("users.alsoMove.access", { branches: scopeInWords(offeredScope, wording) })} />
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
        <WhatChanges lines={lines} effect={effect} />
      )}
    </FormLayout>
  );
}
