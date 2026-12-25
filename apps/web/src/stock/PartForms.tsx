import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  createInventoryItemPayload,
  INVENTORY_ITEM_NAME_MAX,
  INVENTORY_UNITS,
  inventoryItemName,
  inventoryMinimumQuantity,
  type InventoryItem,
  type UpdateInventoryItemPayload,
} from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, QuantityField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../auth/store.js";
import { useCategories } from "../categories/useCategories.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { stockQueryKey } from "./useInventoryItems.js";
import { unitWord } from "./unit-word.js";

/** What a form that picks a part holds: enough to name it and count it. */
export type PartChoice = Pick<InventoryItem, "id" | "name" | "unit">;

/** A part category's label in the reader's language. */
export function categoryLabel(category: { labelFr: string; labelEn: string }, language: string): string {
  return language.startsWith("en") ? category.labelEn : category.labelFr;
}

function useUnitOptions() {
  const { t } = useTranslation();
  return INVENTORY_UNITS.map((unit) => ({ value: unit, label: t(`stock.units.${unit}`) }));
}

function useCategoryOptions() {
  const { i18n } = useTranslation();
  const categories = useCategories("PART_CATEGORY");
  return (categories.data ?? []).map((category) => ({
    value: category.code,
    label: categoryLabel(category, i18n.language),
  }));
}

export interface CreatePartFormProps {
  /** What was typed in the picker: the form opens with it as the name. */
  initialName?: string | undefined;
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  /** The new part, once the server has it, so the picker can select it. */
  onCreated?: ((part: PartChoice) => void) | undefined;
  onDismiss: () => void;
}

/**
 * Create a part (#753), a Quick entry opened from the part picker or the Parts
 * tab: name, unit, and a category when the company has part categories. The
 * new part comes back to whoever opened the form, already selected.
 */
export function CreatePartForm({ initialName = "", surface, client = commandClient, onCreated, onDismiss }: CreatePartFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const units = useUnitOptions();
  const categories = useCategoryOptions();

  const state = useCommandForm(createInventoryItemPayload, "create-inventory-item", 1, {
    defaults: () => ({
      id: crypto.randomUUID(),
      unit: "PIECE" as const,
      ...(initialName.trim() === "" ? {} : { name: initialName.trim() }),
    }),
    success: { namespace: "stock", message: "partCreated" },
    onDone: () => {
      const values = createInventoryItemPayload.parse(state.form.getValues());
      void queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
      onCreated?.({ id: values.id, name: values.name, unit: values.unit });
    },
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      title={label("create-inventory-item")}
    >
      <TextField
        name="name"
        label={t("stock.form.name")}
        placeholder={t("stock.form.namePlaceholder")}
        maxLength={INVENTORY_ITEM_NAME_MAX}
        autoComplete="off"
      />
      <ChoiceField name="unit" label={t("stock.form.unit")} options={units} />
      {categories.length > 0 && (
        <FormOptional>
          <ChoiceField
            name="categoryCode"
            label={t("stock.form.category")}
            placeholder={t("stock.form.noCategory")}
            options={categories}
          />
        </FormOptional>
      )}
    </FormLayout>
  );
}

/** The edit as the form holds it; the status is a word, sent as `active`. */
const editPartValues = z.object({
  itemId: z.uuid(),
  name: inventoryItemName,
  unit: z.enum(INVENTORY_UNITS),
  categoryCode: z.string().min(1).max(40).optional(),
  minimumQuantity: inventoryMinimumQuantity.optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]),
});
type EditPartValues = z.infer<typeof editPartValues>;

export function toUpdatePayload(values: EditPartValues): UpdateInventoryItemPayload {
  return {
    itemId: values.itemId,
    name: values.name,
    unit: values.unit,
    categoryCode: values.categoryCode ?? null,
    minimumQuantity: values.minimumQuantity ?? null,
    active: values.status === "ACTIVE",
  };
}

export interface EditPartFormProps {
  item: InventoryItem;
  surface?: "dialog" | "panel" | undefined;
  client?: CommandClient | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/**
 * Edit a part (Direction and the Administrateur): its name, unit, category,
 * minimum and whether it is still offered. A plain edit against the version on
 * screen (ADR-0008); deactivating keeps the part and its history.
 */
export function EditPartForm({ item, surface, client = commandClient, onDone, onDismiss }: EditPartFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const units = useUnitOptions();
  const categories = useCategoryOptions();
  const intent = useRef<CommandIntent<UpdateInventoryItemPayload> | undefined>(undefined);

  async function send(values: EditPartValues): Promise<CommandFormSent> {
    intent.current ??= createCommandIntent<UpdateInventoryItemPayload>(client, "update-inventory-item", 1);
    const result = await intent.current.submit(toUpdatePayload(values), { expectedVersion: item.rowVersion });
    if (!result.ok) return result;
    await queryClient.invalidateQueries({ queryKey: stockQueryKey(session?.workspaceSlug) });
    return result;
  }

  const state = useCommandForm(editPartValues, "update-inventory-item", 1, {
    defaults: () => ({
      itemId: item.id,
      name: item.name,
      unit: item.unit,
      ...(item.category === null ? {} : { categoryCode: item.category.code }),
      ...(item.minimumQuantity === null ? {} : { minimumQuantity: item.minimumQuantity }),
      status: item.active ? ("ACTIVE" as const) : ("INACTIVE" as const),
    }),
    success: { namespace: "stock", message: "partUpdated" },
    send,
    onDone,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="quick-entry"
      form={state}
      surface={surface}
      title={label("update-inventory-item")}
    >
      <TextField name="name" label={t("stock.form.name")} maxLength={INVENTORY_ITEM_NAME_MAX} autoComplete="off" />
      <QuantityField
        name="minimumQuantity"
        label={t("stock.form.minimum")}
        help={t("stock.form.minimumHelp")}
        unit={unitWord(t, item.unit)}
      />
      <ChoiceField name="unit" label={t("stock.form.unit")} options={units} />
      <ChoiceField
        name="status"
        label={t("stock.form.status")}
        help={t("stock.form.statusHelp")}
        options={[
          { value: "ACTIVE", label: t("stock.parts.status.active") },
          { value: "INACTIVE", label: t("stock.parts.status.inactive") },
        ]}
      />
      {categories.length > 0 && (
        <FormOptional>
          <ChoiceField
            name="categoryCode"
            label={t("stock.form.category")}
            placeholder={t("stock.form.noCategory")}
            options={categories}
          />
        </FormOptional>
      )}
    </FormLayout>
  );
}
