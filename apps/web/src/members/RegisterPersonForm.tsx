import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import { registerPersonPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import type { LoginPerson } from "./login-person.js";
import { useAssetRegistrationReference } from "../reference/asset-registration.js";
import { useCreatedElsewhereNotice, useFollowShellBranch } from "../shell/branch-scope.js";

type RegisterPersonPayload = z.infer<typeof registerPersonPayload>;

const PERSON_ROLES = registerPersonPayload.shape.defaultRole.unwrap().options;

/**
 * Add a person: the name, then the phone. The branch is asked only of someone
 * who holds more than one, and starts on the one in the shell. A form that
 * opens this one to name a driver passes its own branch, which is then not asked.
 * A person alone cannot sign in: whoever may give a login is offered it once
 * the person is saved.
 */
export function RegisterPersonForm({
  branchCode,
  client = commandClient,
  onDone,
  onCreateLogin,
  onDismiss,
}: {
  branchCode?: string | undefined;
  client?: CommandClient | undefined;
  onDone?: ((personId: string) => void) | undefined;
  onCreateLogin?: ((person: LoginPerson) => void) | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const reference = useAssetRegistrationReference();
  const branches = useMemo(
    () => (branchCode === undefined ? (reference.data?.branches ?? []) : []),
    [branchCode, reference.data],
  );
  const elsewhere = useCreatedElsewhereNotice();
  const [intent] = useState(() => createCommandIntent<RegisterPersonPayload>(client, "register-person", 1));

  const state = useCommandForm(registerPersonPayload, "register-person", 1, {
    defaults: () => ({ personId: crypto.randomUUID(), branchCode: branchCode ?? "" }),
    send: async (values: RegisterPersonPayload) => {
      const result = await intent.submit(values);
      if (!result.ok) return result;
      return {
        ...result,
        extraLines: [
          ...(branchCode === undefined ? (elsewhere({ branchCode: values.branchCode })?.extraLines ?? []) : []),
          ...(onCreateLogin === undefined ? [] : [t("persons.login.noneYet")]),
        ],
      };
    },
    success: (_outcome, values) => ({ namespace: "activities", message: "personRegistered", values: { name: values.displayName } }),
    followUp: (_steps, values, { recordId, rowVersion }) =>
      onCreateLogin === undefined
        ? undefined
        : {
            label: label({ command: "add-member", intent: "person" }),
            onClick: () =>
              onCreateLogin({
                id: recordId,
                displayName: values.displayName,
                defaultRole: values.defaultRole ?? null,
                branchId: branches.find((branch) => branch.code === values.branchCode)?.id,
                rowVersion,
              }),
          },
    onDone: ({ recordId }) => {
      void queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "persons"] });
      onDone?.(recordId);
    },
    onDismiss,
    client,
  });
  useFollowShellBranch(branches, state.form.watch("branchCode"), (code) => {
    if (branchCode !== undefined) return;
    state.form.setValue("branchCode", code, { shouldValidate: state.form.formState.isSubmitted });
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      title={label("register-person")}
      ready={branchCode !== undefined || branches.length > 0}
    >
      <TextField
        name="displayName"
        label={t("activities.registerPerson.nameLabel")}
        placeholder={t("activities.registerPerson.namePlaceholder")}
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
      {branches.length > 1 && (
        <ChoiceField
          name="branchCode"
          label={t("persons.branchLabel")}
          options={branches.map((branch) => ({ value: branch.code, label: branch.name }))}
        />
      )}
      <FormOptional>
        <ChoiceField
          name="defaultRole"
          label={t("activities.registerPerson.roleLabel")}
          placeholder={t("activities.registerPerson.rolePlaceholder")}
          options={PERSON_ROLES.map((role) => ({ value: role, label: t(`persons.roles.${role}`) }))}
        />
      </FormOptional>
    </FormLayout>
  );
}
