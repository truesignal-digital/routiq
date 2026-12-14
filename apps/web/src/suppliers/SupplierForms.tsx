import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  registerSupplierPayload,
  SUPPLIER_KINDS,
  supplierKind,
  supplierName,
  supplierPhone,
  type SupplierKind,
  type SupplierListItem,
  type UpdateSupplierPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";

interface SupplierFormProps {
  client?: CommandClient | undefined;
  /** After the command committed; the host refreshes the list. */
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

function useKindOptions() {
  const { t } = useTranslation();
  return SUPPLIER_KINDS.map((kind) => ({ value: kind, label: t(`suppliers.kinds.${kind}`) }));
}

/** A new supplier from the Suppliers list: a name, a kind, a phone if known. */
export function RegisterSupplierForm({
  client = commandClient,
  defaultKind,
  onDone,
  onDismiss,
}: SupplierFormProps & { defaultKind?: SupplierKind | undefined }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const kinds = useKindOptions();
  const form = useCommandForm(registerSupplierPayload, "register-supplier", 1, {
    defaults: () => ({ supplierId: crypto.randomUUID(), ...(defaultKind === undefined ? {} : { kind: defaultKind }) }),
    success: { namespace: "suppliers", message: "registered" },
    onDone,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="record"
      form={form}
      title={label("register-supplier")}
      description={t("suppliers.form.registerDescription")}
      hint={t("suppliers.form.hint")}
    >
      <TextField name="displayName" label={t("suppliers.fields.displayName")} maxLength={160} />
      <ChoiceField name="kind" label={t("suppliers.fields.kind")} options={kinds} />
      <TextField name="phone" label={t("suppliers.fields.phone")} maxLength={40} autoComplete="tel" />
    </FormLayout>
  );
}

/** The edit as the form holds it; `active` is a choice, sent as the boolean the command takes. */
const editSupplierValues = z.object({
  supplierId: z.uuid(),
  displayName: supplierName,
  kind: supplierKind,
  phone: supplierPhone.optional(),
  active: z.enum(["ACTIVE", "INACTIVE"]),
});
type EditSupplierValues = z.infer<typeof editSupplierValues>;

/**
 * Rename, re-kind, change the phone, deactivate or reactivate (update-supplier)
 * at the version on screen. Entries keep the name they were recorded with.
 */
export function EditSupplierForm({
  supplier,
  client = commandClient,
  onDone,
  onDismiss,
}: SupplierFormProps & { supplier: SupplierListItem }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const kinds = useKindOptions();
  const [intent] = useState(() => createCommandIntent<UpdateSupplierPayload>(client, "update-supplier", 1));
  const form = useCommandForm(editSupplierValues, "update-supplier", 1, {
    defaults: () => ({
      supplierId: supplier.id,
      displayName: supplier.displayName,
      kind: supplier.kind,
      ...(supplier.phone === null ? {} : { phone: supplier.phone }),
      active: supplier.active ? ("ACTIVE" as const) : ("INACTIVE" as const),
    }),
    send: (values: EditSupplierValues) =>
      intent.submit(
        {
          supplierId: values.supplierId,
          displayName: values.displayName,
          kind: values.kind,
          // An emptied phone is cleared, not kept.
          phone: values.phone ?? null,
          active: values.active === "ACTIVE",
        },
        { expectedVersion: supplier.rowVersion },
      ),
    success: { namespace: "suppliers", message: "updated" },
    onDone,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="record"
      form={form}
      title={label("update-supplier")}
      description={t("suppliers.form.editDescription")}
    >
      <TextField name="displayName" label={t("suppliers.fields.displayName")} maxLength={160} />
      <ChoiceField name="kind" label={t("suppliers.fields.kind")} options={kinds} />
      <TextField name="phone" label={t("suppliers.fields.phone")} maxLength={40} autoComplete="tel" />
      <ChoiceField
        name="active"
        label={t("suppliers.fields.active")}
        help={t("suppliers.form.activeHelp")}
        options={[
          { value: "ACTIVE", label: t("suppliers.active") },
          { value: "INACTIVE", label: t("suppliers.inactive") },
        ]}
      />
    </FormLayout>
  );
}
