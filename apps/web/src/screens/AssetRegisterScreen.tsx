import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DateField } from "@/components/date-field";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  assetIdentityFields,
  CHASSIS_NUMBER_MAX_LENGTH,
  REGISTRATION_NUMBER_MAX_LENGTH,
  registerAssetPayload,
  templateFieldIssues,
  TEMPLATE_CODES,
  TEMPLATE_FIELDS,
} from "@routiq/contracts";
import { z } from "zod";
import { useForm, useFormContext, type FieldPath } from "react-hook-form";
import { formatMoney, localizedLabel } from "@/lib/format";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useCommandLabel } from "@/commands/labels.js";
import {
  FormPage,
  type FormPageMissing,
  type FormPageSection,
  type FormPageSummaryRow,
} from "@/components/form-page.js";
import { FormOptional, kitField } from "@/components/form/form-layout.js";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAssetRegistrationReference } from "@/reference/asset-registration";
import {
  useCreatedElsewhereNotice,
  useFollowShellBranch,
} from "@/shell/branch-scope.js";
import { useActiveSession } from "@/auth/store";
import { useMeContext } from "@/auth/me.js";
import { applyTemplateFieldMetadata, applyValidationMetadata } from "@/commands/field-errors";
import { commandClient, commandStatusStore } from "@/commands/instance";
import { createCommandIntent } from "@/commands/intent";
import { FileUpload } from "@/components/ui/file-upload";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { ErrorBanner } from "@/components/error-banner.js";

/**
 * The plate and chassis number follow the contract's rule in the Details edit's
 * words, so both forms refuse the same value with the same sentence (#122). A
 * blank one is none at all. Checked on the field itself so the message shows
 * before the required fields are filled.
 */
function identityField(field: keyof typeof assetIdentityFields, message: () => string) {
  return z
    .string()
    .optional()
    .transform((value, ctx) => {
      const text = value?.trim() || undefined;
      if (text !== undefined && !assetIdentityFields[field].safeParse(text).success) {
        ctx.addIssue({ code: "custom", message: message() });
      }
      return text;
    });
}

function registerAssetForm(t: TFunction) {
  return registerAssetPayload.extend({
    registrationNumber: identityField("registrationNumber", () => t("form.errors.invalid")),
    chassisNumber: identityField("chassisNumber", () =>
      t("vehicle.details.edit.errors.chassisTooLong", { max: CHASSIS_NUMBER_MAX_LENGTH }),
    ),
  });
}

type FormInput = z.input<ReturnType<typeof registerAssetForm>>;
type FormOutput = z.output<ReturnType<typeof registerAssetForm>>;

const CAPACITY_UNITS = ["KG", "TONNE", "M3", "SEAT"] as const;

export function AssetRegisterScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const reference = useAssetRegistrationReference();

  const [assetId] = useState(() => crypto.randomUUID());
  const intentRef = useRef(createCommandIntent<FormOutput>(commandClient, "register-asset", 2));
  const [activeCommandId, setActiveCommandId] = useState<string>();
  const [artifactIds, setArtifactIds] = useState<string[]>([]);
  const [errorCode, setErrorCode] = useState<string>();
  const me = useMeContext();

  const statuses = useSyncExternalStore(
    (onChange) => commandStatusStore.subscribe(onChange),
    () => commandStatusStore.getSnapshot(),
  );
  const submitting =
    activeCommandId !== undefined && statuses.get(activeCommandId)?.state === "submitting";

  const formSchema = useMemo(
    () =>
      registerAssetForm(t).superRefine((data, ctx) => {
        for (const issue of templateFieldIssues(data.templateCode, data.customValues)) {
          ctx.addIssue({
            code: "custom",
            path: ["customValues", issue.key],
            message: t(`assets.form.fieldErrors.${issue.kind}`),
          });
        }
      }),
    [t],
  );

  const form = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      assetId,
      assetCode: "",
      assetClassCode: "",
      templateCode: "TRUCKING",
      branchCode: "",
      customValues: {},
    },
  });
  const templateCode = form.watch("templateCode");
  const acquisitionAmount = form.watch("acquisitionAmountMinor");
  const branchCode = form.watch("branchCode");

  const branches = reference.data?.branches ?? [];
  useFollowShellBranch(branches, branchCode, (code) =>
    form.setValue("branchCode", code),
  );
  // The assets list this navigates to is narrowed by the shell, so an asset
  // registered into another agency would land off screen unannounced.
  const createdElsewhereNotice = useCreatedElsewhereNotice();

  /**
   * ADR-0004: a workspace runs the presets it enabled. Undefined means /v1/me
   * has not answered, in which case offering all of them matches today's
   * behaviour and the server stays the enforcement point.
   */
  const enabledPresets = me?.enabledPresets;
  const templateChoices = enabledPresets ?? [...TEMPLATE_CODES];
  useEffect(() => {
    // Also corrects the default when /v1/me lands after the form mounts.
    const [sole] = templateChoices;
    if (sole !== undefined && !templateChoices.includes(templateCode)) {
      form.setValue("templateCode", sole);
    }
  }, [templateChoices, templateCode, form]);
  const templateFields = useMemo(() => TEMPLATE_FIELDS[templateCode] ?? [], [templateCode]);

  async function onSubmit(values: FormOutput) {
    setErrorCode(undefined);
    const options = artifactIds.length > 0 ? { sourceArtifactIds: artifactIds } : {};
    setActiveCommandId(intentRef.current.current(values, options).envelope.commandId);
    const result = await intentRef.current.submit(values, options);
    if (!result.ok) {
      const setFieldError = (field: string, message: string) =>
        form.setError(field as Parameters<typeof form.setError>[0], { type: "server", message });
      if (result.code === "TEMPLATE_FIELD_INVALID") {
        applyTemplateFieldMetadata(result.metadata, t, setFieldError);
      } else if (result.code === "VALIDATION_FAILED") {
        applyValidationMetadata(result.metadata, t, setFieldError);
      } else if (result.code === "DUPLICATE_ASSET_CODE") {
        setFieldError("assetCode", t("errors.DUPLICATE_ASSET_CODE"));
      } else if (result.code === "DUPLICATE_REGISTRATION_NUMBER") {
        setFieldError("registrationNumber", t("errors.DUPLICATE_REGISTRATION_NUMBER"));
      }
      setErrorCode(result.code);
      return;
    }
    notifyCommandSuccess(
      "assets",
      "registered",
      result.outcome.warnings,
      createdElsewhereNotice({ branchCode: values.branchCode }) ?? {},
    );
    await queryClient.invalidateQueries({
      queryKey: ["ws", session?.workspaceSlug, "assets"],
    });
    void navigate({ to: "/assets/list" });
  }

  const labelFor = (item: { labelFr: string; labelEn: string }) =>
    localizedLabel(item);

  const values = form.watch();
  const assetClass = reference.data?.assetClasses.find((c) => c.code === values.assetClassCode);
  const branch = branches.find((b) => b.code === values.branchCode);

  const missing: FormPageMissing[] = [
    { field: "assetCode", label: t("assets.form.assetCode"), empty: !filled(values.assetCode) },
    { field: "assetClassCode", label: t("assets.form.assetClass"), empty: !filled(values.assetClassCode) },
    { field: "branchCode", label: t("assets.form.branch"), empty: !filled(values.branchCode) },
    { field: "templateCode", label: t("assets.form.template"), empty: !filled(values.templateCode) },
    ...templateFields
      .filter((templateField) => templateField.required === true)
      .map((templateField) => ({
        field: `customValues.${templateField.key}`,
        label: t(`assets.form.custom.${templateField.key}`),
        empty: !filled(values.customValues?.[templateField.key]),
      })),
  ]
    .filter((item) => item.empty)
    .map(({ field, label }) => ({ field, label }));

  const required = (templateField: (typeof templateFields)[number]) => templateField.required === true;
  const customField = (templateField: (typeof templateFields)[number]) => (
    <RegisterField
      key={templateField.key}
      name={`customValues.${templateField.key}`}
      label={t(`assets.form.custom.${templateField.key}`)}
      required={templateField.required === true}
      type={templateField.type === "number" ? "decimal" : "text"}
    />
  );

  const sections: FormPageSection[] = [
    {
      id: "vehicle",
      title: t("assets.form.sections.vehicle"),
      fields: [
        "assetCode",
        "registrationNumber",
        "assetClassCode",
        "branchCode",
        "templateCode",
        "customValues",
        "manufacturer",
        "model",
        "modelYear",
        "chassisNumber",
        "capacityValue",
        "capacityUnit",
        "acquisitionDate",
        "acquisitionAmountMinor",
        "papers",
      ],
      state: {
        missing: missing.length,
        started: [values.assetCode, values.registrationNumber, values.assetClassCode].some(filled),
      },
      children: (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            <FormField
              control={form.control}
              name="assetCode"
              render={({ field }) => (
                <FormItem data-field="assetCode">
                  <FormLabel>{t("assets.form.assetCode")}</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormDescription>{t("assets.form.assetCodeHelp")}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <RegisterField
              name="registrationNumber"
              label={t("assets.form.registrationNumber")}
              maxLength={REGISTRATION_NUMBER_MAX_LENGTH}
            />
            <SelectField
              name="assetClassCode"
              label={t("assets.form.assetClass")}
              options={(reference.data?.assetClasses ?? []).map((c) => ({ value: c.code, label: labelFor(c) }))}
            />
            <SelectField
              name="branchCode"
              label={t("assets.form.branch")}
              options={branches.map((b) => ({ value: b.code, label: `${b.name} (${b.code})` }))}
            />
            {/* A single-preset workspace has nothing to choose: the effect above
                keeps the field on the one preset it runs (ADR-0004). */}
            {templateChoices.length > 1 && (
              <SelectField
                name="templateCode"
                label={t("assets.form.template")}
                options={templateChoices.map((code) => ({ value: code, label: t(`assets.form.templates.${code}`) }))}
              />
            )}
            {templateFields.filter(required).map(customField)}
          </div>
          <FormOptional>
            <RegisterField name="manufacturer" label={t("assets.form.manufacturer")} />
            <RegisterField name="model" label={t("assets.form.model")} />
            <RegisterField name="modelYear" label={t("assets.form.modelYear")} type="whole" />
            <RegisterField name="chassisNumber" label={t("assets.form.chassisNumber")} />
            <RegisterField name="capacityValue" label={t("assets.form.capacityValue")} type="decimal" />
            <SelectField
              name="capacityUnit"
              label={t("assets.form.capacityUnit")}
              options={CAPACITY_UNITS.map((unit) => ({ value: unit, label: t(`assets.form.units.${unit}`) }))}
            />
            {templateFields.filter((templateField) => !required(templateField)).map(customField)}
            <AcquisitionDateField name="acquisitionDate" label={t("assets.form.acquisitionDate")} />
            <RegisterField
              name="acquisitionAmountMinor"
              label={t("assets.form.acquisitionAmount")}
              type="whole"
              help={
                typeof acquisitionAmount === "number" && Number.isFinite(acquisitionAmount)
                  ? formatMoney(acquisitionAmount)
                  : undefined
              }
            />
            <div data-field="papers" className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("finance.record.evidenceLabel")}</span>
              <FileUpload onChange={setArtifactIds} accept="image/jpeg,image/png,image/webp,application/pdf" />
            </div>
          </FormOptional>
        </div>
      ),
    },
  ];

  const makeAndModel = [values.manufacturer, values.model].filter(filled).join(" ");
  // What must be filled is listed once, under "Still missing"; this list holds what was entered.
  const entered: { label: string; value: string | undefined }[] = [
    { label: t("assets.form.assetCode"), value: values.assetCode || undefined },
    { label: t("assets.form.assetClass"), value: assetClass === undefined ? undefined : labelFor(assetClass) },
    { label: t("assets.form.branch"), value: branch?.name },
    { label: t("assets.form.soFar.makeAndModel"), value: makeAndModel || undefined },
    {
      label: t("assets.form.soFar.papers"),
      value: artifactIds.length > 0 ? t("assets.form.soFar.files", { count: artifactIds.length }) : undefined,
    },
  ];
  const summary: FormPageSummaryRow[] = [
    {
      label: t("assets.form.registrationNumber"),
      value: values.registrationNumber || undefined,
      field: "registrationNumber",
    },
    ...entered.filter((row) => row.value !== undefined),
  ];

  return (
    <Form {...form}>
      <FormPage
        title={label("register-asset")}
        onSubmit={(e) => void form.handleSubmit(onSubmit)(e)}
        banner={errorCode !== undefined ? <ErrorBanner code={errorCode} /> : undefined}
        sections={sections}
        summary={summary}
        missing={missing}
        actions={
          <>
            <Button type="button" variant="outline" onClick={() => void navigate({ to: "/assets/list" })}>
              {t("assets.form.cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {label("register-asset", submitting ? "submitting" : "submit")}
            </Button>
          </>
        }
      />
    </Form>
  );
}

function filled(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

function emptyToNumber(value: unknown): unknown {
  if (value === "" || value === undefined || value === null) return undefined;
  const n = Number(value);
  return Number.isNaN(n) ? value : n;
}

interface RegisterFieldProps {
  name: FieldPath<FormInput>;
  label: string;
  required?: boolean;
  type?: "text" | "whole" | "decimal";
  maxLength?: number;
  help?: string | undefined;
}

/**
 * Kit fields, so `FormOptional` counts them and opens on their errors. The
 * payload schema wants `undefined` (not "") for unset optionals and real
 * numbers for numeric fields, so the controller stores the coerced value while
 * the control keeps rendering the raw text.
 */
const RegisterField = kitField(function RegisterField({
  name,
  label,
  required = false,
  type = "text",
  maxLength,
  help,
}: RegisterFieldProps) {
  const { control } = useFormContext<FormInput>();
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem data-field={name}>
          <FormLabel>
            {label}
            {required ? " *" : ""}
          </FormLabel>
          <FormControl>
            <Input
              type={type === "text" ? "text" : "number"}
              inputMode={type === "text" ? undefined : type === "whole" ? "numeric" : "decimal"}
              maxLength={maxLength}
              name={field.name}
              ref={field.ref}
              onBlur={field.onBlur}
              value={toControlValue(field.value)}
              onChange={(event) =>
                field.onChange(type === "text" ? emptyToUndefined(event.target.value) : emptyToNumber(event.target.value))
              }
            />
          </FormControl>
          {help !== undefined && <FormDescription>{help}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}, "text");

const SelectField = kitField(function SelectField({
  name,
  label,
  options,
}: {
  name: FieldPath<FormInput>;
  label: string;
  options: readonly { value: string; label: string }[];
}) {
  const { t } = useTranslation();
  const { control } = useFormContext<FormInput>();
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem data-field={name}>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Select
              value={typeof field.value === "string" && field.value !== "" ? field.value : null}
              onValueChange={(value) => field.onChange(value ?? "")}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder={t("assets.form.choose")} />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}, "choice");

const AcquisitionDateField = kitField(function AcquisitionDateField({
  name,
  label,
}: {
  name: "acquisitionDate";
  label: string;
}) {
  const { control } = useFormContext<FormInput>();
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem data-field={name}>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <DateField
              name={field.name}
              ref={field.ref}
              onBlur={field.onBlur}
              value={String(toControlValue(field.value))}
              onChange={(next) => field.onChange(emptyToUndefined(next))}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}, "date");

function toControlValue(value: unknown): string | number {
  return typeof value === "string" || typeof value === "number" ? value : "";
}
