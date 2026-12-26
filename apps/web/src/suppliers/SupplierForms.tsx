import { useState } from "react";
import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  registerSupplierV2Payload,
  SUPPLIER_CONTACT_MAX,
  type SupplierListItem,
  type UpdateSupplierV2Payload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, NoteField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { SupplierTypeField } from "./SupplierTypeField.js";
import { useSupplierRefresh } from "./useSupplierRefresh.js";

interface SupplierFormProps {
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

const CONTACT_FIELDS = ["contactName", "phone", "email", "town", "address", "locationNote"] as const;

/** Who to ask for and where to find them: never required, folded until one is filled. */
function ContactFields() {
  const { t } = useTranslation();
  return (
    <FormOptional>
      <TextField
        name="contactName"
        label={t("suppliers.fields.contactName")}
        maxLength={SUPPLIER_CONTACT_MAX.contactName}
      />
      <TextField name="email" label={t("suppliers.fields.email")} maxLength={SUPPLIER_CONTACT_MAX.email} autoComplete="off" />
      <TextField name="town" label={t("suppliers.fields.town")} maxLength={SUPPLIER_CONTACT_MAX.town} />
      <TextField name="address" label={t("suppliers.fields.address")} maxLength={SUPPLIER_CONTACT_MAX.address} />
      <NoteField
        name="locationNote"
        label={t("suppliers.fields.locationNote")}
        placeholder={t("suppliers.form.locationNoteExample")}
        maxLength={SUPPLIER_CONTACT_MAX.locationNote}
      />
    </FormOptional>
  );
}

/** A new supplier from the Suppliers list: a name, what it sells, and how to reach it when that is known. */
export function RegisterSupplierForm({ client = commandClient, onDone, onDismiss }: SupplierFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useSupplierRefresh();
  const form = useCommandForm(registerSupplierV2Payload, "register-supplier", 2, {
    defaults: () => ({ supplierId: crypto.randomUUID() }),
    success: { namespace: "suppliers", message: "registered" },
    onDone: () => {
      void refresh();
      onDone?.();
    },
    onDismiss,
    client,
  });

  return (
    <FormLayout kind="record" form={form} title={label("register-supplier")}>
      <TextField name="displayName" label={t("suppliers.fields.displayName")} maxLength={160} />
      <SupplierTypeField name="type" label={t("suppliers.fields.kind")} />
      <TextField name="phone" label={t("suppliers.fields.phone")} maxLength={SUPPLIER_CONTACT_MAX.phone} autoComplete="off" />
      <ContactFields />
    </FormLayout>
  );
}

/** The edit as the form holds it; `active` is a choice, sent as the boolean the command takes. */
const editSupplierValues = registerSupplierV2Payload.extend({ active: z.enum(["ACTIVE", "INACTIVE"]) });
type EditSupplierValues = z.infer<typeof editSupplierValues>;

const words = (value: string | null | undefined) => value?.trim() || null;

/**
 * What the form would change, and nothing else: an emptied contact field is
 * cleared, one left alone is not sent. Undefined while everything reads as it
 * was, spaces aside, which is when there is nothing to save (#826).
 */
export function supplierChanges(
  supplier: SupplierListItem,
  values: { [Key in keyof EditSupplierValues]?: EditSupplierValues[Key] | undefined },
): UpdateSupplierV2Payload | undefined {
  const { type } = values;
  const name = words(values.displayName);
  const active = values.active === "ACTIVE";
  const changes: Omit<UpdateSupplierV2Payload, "supplierId"> = {
    ...(name === supplier.displayName ? {} : { displayName: name ?? "" }),
    ...(type !== undefined && "code" in type && type.code === supplier.type.code ? {} : { type }),
    ...Object.fromEntries(
      CONTACT_FIELDS.flatMap((field) => {
        const value = words(values[field]);
        return value === supplier[field] ? [] : [[field, value]];
      }),
    ),
    ...(active === supplier.active ? {} : { active }),
  };
  return Object.keys(changes).length === 0 ? undefined : { supplierId: supplier.id, ...changes };
}

/**
 * Rename, re-type, change how to reach it, deactivate or reactivate
 * (update-supplier) at the version on screen. Entries keep the name they were
 * recorded with.
 */
export function EditSupplierForm({
  supplier,
  client = commandClient,
  onDone,
  onDismiss,
}: SupplierFormProps & { supplier: SupplierListItem }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useSupplierRefresh();
  const [intent] = useState(() => createCommandIntent<UpdateSupplierV2Payload>(client, "update-supplier", 2));
  const form = useCommandForm(editSupplierValues, "update-supplier", 2, {
    defaults: () => ({
      supplierId: supplier.id,
      displayName: supplier.displayName,
      type: { code: supplier.type.code },
      ...Object.fromEntries(CONTACT_FIELDS.flatMap((field) => (supplier[field] === null ? [] : [[field, supplier[field]]]))),
      active: supplier.active ? ("ACTIVE" as const) : ("INACTIVE" as const),
    }),
    send: (values: EditSupplierValues) =>
      intent.submit(supplierChanges(supplier, values) ?? { supplierId: supplier.id }, {
        expectedVersion: supplier.rowVersion,
      }),
    success: { namespace: "suppliers", message: "updated" },
    onDone: () => {
      void refresh();
      onDone?.();
    },
    onDismiss,
    client,
  });
  const values = useWatch({ control: form.form.control });

  return (
    <FormLayout
      kind="record"
      form={form}
      title={label("update-supplier")}
      description={t("suppliers.form.editDescription")}
      ready={supplierChanges(supplier, values as Partial<EditSupplierValues>) !== undefined}
    >
      <TextField name="displayName" label={t("suppliers.fields.displayName")} maxLength={160} />
      <SupplierTypeField name="type" label={t("suppliers.fields.kind")} current={supplier.type} />
      <TextField name="phone" label={t("suppliers.fields.phone")} maxLength={SUPPLIER_CONTACT_MAX.phone} autoComplete="off" />
      <ContactFields />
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
