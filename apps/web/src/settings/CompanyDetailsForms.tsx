import { useState } from "react";
import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import {
  COMPANY_NAME_MAX,
  removeCompanyLogoPayload,
  updateCompanyDetailsPayload,
  type CompanySettingsResponse,
  type RemoveCompanyLogoPayload,
  type UpdateCompanyDetailsPayload,
} from "@routiq/contracts";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import { TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { useRefreshCompanySettings } from "./useCompanySettings.js";

export interface CompanyFormProps {
  settings: CompanySettingsResponse;
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

/** What a company-settings form says when someone else changed them first, and how it starts over. */
export function useCompanyConflict(onDismiss: () => void) {
  const { t } = useTranslation();
  const refresh = useRefreshCompanySettings();
  return {
    conflict: { title: t("settings.company.conflictTitle"), body: t("settings.company.conflictBody") },
    onReload: async () => {
      await refresh();
      onDismiss();
    },
  };
}

/** The name every member sees (#348, #889). */
export function CompanyNameForm({ settings, client = commandClient, onDismiss }: CompanyFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCompanySettings();
  const conflict = useCompanyConflict(onDismiss);
  const [intent] = useState(() => createCommandIntent<UpdateCompanyDetailsPayload>(client, "update-company-details", 1));
  const form = useCommandForm(updateCompanyDetailsPayload, "update-company-details", 1, {
    defaults: () => ({ name: settings.name }),
    send: (values: UpdateCompanyDetailsPayload) => intent.submit(values, { expectedVersion: settings.version }),
    success: { namespace: "settings", message: "companyUpdated" },
    onDone: () => void refresh(),
    onDismiss,
    client,
  });
  const name = useWatch({ control: form.form.control, name: "name" });

  return (
    <FormLayout
      kind="quick-entry"
      form={form}
      title={label("update-company-details")}
      ready={name?.trim() !== settings.name}
      {...conflict}
    >
      <TextField
        name="name"
        label={t("settings.company.name")}
        help={t("settings.company.nameHelp")}
        maxLength={COMPANY_NAME_MAX}
        autoComplete="off"
      />
    </FormLayout>
  );
}

/** Back to ROUTIQ's logo. The file stays in the company's history. */
export function RemoveLogoForm({ settings, client = commandClient, onDismiss }: CompanyFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCompanySettings();
  const conflict = useCompanyConflict(onDismiss);
  const [intent] = useState(() => createCommandIntent<RemoveCompanyLogoPayload>(client, "remove-company-logo", 1));
  const form = useCommandForm(removeCompanyLogoPayload, "remove-company-logo", 1, {
    defaults: () => ({}),
    send: () => intent.submit({}, { expectedVersion: settings.version }),
    success: { namespace: "settings", message: "logoRemoved" },
    onDone: () => void refresh(),
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="decision"
      tone="destructive"
      form={form}
      title={label("remove-company-logo")}
      description={t("settings.logo.removeHint")}
      {...conflict}
    >
      {null}
    </FormLayout>
  );
}
