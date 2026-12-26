import { useMemo, useState } from "react";
import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  CATEGORY_KINDS,
  PROFITABILITY_LAYERS,
  type CategoryKind,
  type CommandResult,
  type CompanyCategory,
  type CreateCategoryPayload,
  type DeactivateCategoryPayload,
  type RelabelCategoryPayload,
} from "@routiq/contracts";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ChoiceField, TextField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { localizedLabel } from "@/lib/format.js";
import { categoryCode, nameTaken, takesLayer } from "./categories.js";
import { useRefreshCategories } from "./useCompanySettings.js";

interface CategoryFormProps {
  /** The company's categories: a second one of the same name in a list is refused here. */
  categories: readonly CompanyCategory[];
  client?: CommandClient | undefined;
  onDismiss: () => void;
}

const LABEL_MAX = 60;
const names = {
  labelFr: z.string().trim().min(1).max(LABEL_MAX),
  labelEn: z.string().trim().max(LABEL_MAX).optional(),
};

const refuseTakenName = (ctx: z.RefinementCtx) =>
  ctx.addIssue({ code: "custom", path: ["labelFr"], params: { message: "settings.categories.nameTaken" } });

/** Both names: a company that works in French alone writes one. */
function NameFields() {
  const { t } = useTranslation();
  return (
    <>
      <TextField name="labelFr" label={t("settings.categories.labelFr")} maxLength={LABEL_MAX} autoComplete="off" />
      <TextField
        name="labelEn"
        label={t("settings.categories.labelEn")}
        help={t("settings.categories.labelEnHelp")}
        maxLength={LABEL_MAX}
        autoComplete="off"
      />
    </>
  );
}

/** A new category in one of the company's lists; its code is made from its French name. */
export function CreateCategoryForm({
  categories,
  kinds,
  kind: startingKind,
  client = commandClient,
  onDismiss,
}: CategoryFormProps & { kinds: readonly CategoryKind[]; kind?: CategoryKind | undefined }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCategories();
  const [id] = useState(() => crypto.randomUUID());
  const [intent] = useState(() => createCommandIntent<CreateCategoryPayload>(client, "create-category", 1));
  const schema = useMemo(
    () =>
      z
        .object({ kind: z.enum(CATEGORY_KINDS), ...names, profitabilityLayer: z.enum(PROFITABILITY_LAYERS).optional() })
        .superRefine((values, ctx) => {
          if (takesLayer(values.kind) && values.profitabilityLayer === undefined) {
            ctx.addIssue({ code: "custom", path: ["profitabilityLayer"], params: { message: "form.errors.required" } });
          }
          if (nameTaken(categories, values.kind, [values.labelFr, values.labelEn])) refuseTakenName(ctx);
        }),
    [categories],
  );
  const form = useCommandForm(schema, "create-category", 1, {
    defaults: () => (startingKind === undefined ? {} : { kind: startingKind }),
    send: ({ kind, labelFr, labelEn, profitabilityLayer }: z.infer<typeof schema>) =>
      intent.submit({
        id,
        kind,
        code: categoryCode(labelFr, new Set(categories.filter((row) => row.kind === kind).map((row) => row.code))),
        labelFr,
        labelEn: labelEn || labelFr,
        ...(takesLayer(kind) && profitabilityLayer !== undefined ? { profitabilityLayer } : {}),
      }),
    success: (_outcome: CommandResult, values: z.infer<typeof schema>) => ({
      namespace: "settings",
      message: "categoryCreated",
      values: { name: values.labelFr.trim() },
    }),
    onDone: () => void refresh(),
    onDismiss,
    client,
  });
  const kind = useWatch({ control: form.form.control, name: "kind" });

  return (
    <FormLayout
      kind="quick-entry"
      form={form}
      title={label("create-category")}
      description={t("settings.categories.createDescription")}
      alsoRequired={["profitabilityLayer"]}
    >
      <ChoiceField
        name="kind"
        label={t("settings.categories.kind")}
        options={kinds.map((value) => ({ value, label: t(`history.code.categoryKind.${value}`) }))}
      />
      <NameFields />
      {takesLayer(kind) && (
        <ChoiceField
          name="profitabilityLayer"
          stacked
          label={t("settings.categories.layer")}
          help={t("settings.categories.layerHelp")}
          options={PROFITABILITY_LAYERS.map((value) => ({ value, label: t(`vehicle.layers.${value}`) }))}
        />
      )}
    </FormLayout>
  );
}

/** Renames a category at the version on screen; its code, and what was filed under it, stay. */
export function RenameCategoryForm({
  category,
  categories,
  client = commandClient,
  onDismiss,
}: CategoryFormProps & { category: CompanyCategory }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCategories();
  const [intent] = useState(() => createCommandIntent<RelabelCategoryPayload>(client, "relabel-category", 1));
  const schema = useMemo(
    () =>
      z.object(names).superRefine((values, ctx) => {
        if (nameTaken(categories, category.kind, [values.labelFr, values.labelEn], category.id)) refuseTakenName(ctx);
      }),
    [categories, category],
  );
  const form = useCommandForm(schema, "relabel-category", 1, {
    defaults: () => ({ labelFr: category.labelFr, labelEn: category.labelEn }),
    send: ({ labelFr, labelEn }: z.infer<typeof schema>) =>
      intent.submit(
        { categoryId: category.id, labelFr, labelEn: labelEn || labelFr },
        { expectedVersion: category.rowVersion },
      ),
    success: { namespace: "settings", message: "categoryRenamed" },
    onDone: () => void refresh(),
    onDismiss,
    client,
  });
  const values = useWatch({ control: form.form.control });
  const labelFr = values.labelFr?.trim() ?? "";
  const changed = labelFr !== category.labelFr || (values.labelEn?.trim() || labelFr) !== category.labelEn;

  return (
    <FormLayout
      kind="quick-entry"
      form={form}
      title={label("relabel-category")}
      description={t("settings.categories.renameDescription")}
      ready={changed}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
    >
      <NameFields />
    </FormLayout>
  );
}

const nothingToFill = z.object({});

/** Asks before a category leaves the forms' lists, or comes back to them. */
export function CategoryStatusForm({
  category,
  client = commandClient,
  onDismiss,
}: Omit<CategoryFormProps, "categories"> & { category: CompanyCategory }) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCategories();
  const command = category.active ? "deactivate-category" : "reactivate-category";
  const name = localizedLabel(category, i18n.language);
  const [intent] = useState(() => createCommandIntent<DeactivateCategoryPayload>(client, command, 1));
  const form = useCommandForm(nothingToFill, command, 1, {
    defaults: () => ({}),
    send: () => intent.submit({ categoryId: category.id }, { expectedVersion: category.rowVersion }),
    success: () => ({
      namespace: "settings",
      message: category.active ? "categoryDeactivated" : "categoryReactivated",
      values: { name },
    }),
    onDone: () => void refresh(),
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="decision"
      {...(category.active ? { tone: "destructive" as const } : {})}
      form={form}
      title={label(command)}
      description={t(category.active ? "settings.categories.deactivateHint" : "settings.categories.reactivateHint", { name })}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
    >
      {null}
    </FormLayout>
  );
}
