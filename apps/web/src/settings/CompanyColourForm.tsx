import { useState, type CSSProperties } from "react";
import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import type { CompanyColour, SetCompanyColourPayload } from "@routiq/contracts";
import { commandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import { FieldFrame, useKitField, type KitFieldProps } from "@/components/form/field.js";
import { FormLayout, kitField } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import { cn } from "@/lib/utils";
import { useCompanyConflict, type CompanyFormProps } from "./CompanyDetailsForms.js";
import { useRefreshCompanySettings } from "./useCompanySettings.js";

const ROUTIQ = "ROUTIQ";
const keyOf = (colour: CompanyColour | null) => (colour === null ? ROUTIQ : `${colour.shade} ${colour.hue}`);

const HUE_NAMES = [
  { until: 68, name: "BROWN" },
  { until: 112, name: "OCHRE" },
  { until: 170, name: "GREEN" },
  { until: 222, name: "TEAL" },
  { until: 285, name: "BLUE" },
  { until: 325, name: "PURPLE" },
] as const;

/** "Bleu foncé": the colour in words, for who cannot see the sample. */
export function useColourName() {
  const { t } = useTranslation();
  return (colour: CompanyColour | null) =>
    colour === null
      ? t("settings.colour.routiq")
      : t(`settings.colour.name.${colour.shade}`, {
          hue: HUE_NAMES.find(({ until }) => colour.hue < until)?.name ?? "PINK",
        });
}

/** A button in the colour, as the app will draw it in the theme on screen. */
export function ColourSample({ colour }: { colour: CompanyColour | null }) {
  const { t } = useTranslation();
  return (
    <span
      aria-hidden
      data-company-colour={colour?.shade ?? ROUTIQ}
      style={{ "--company-hue": colour?.hue ?? 0 } as CSSProperties}
      className="inline-flex h-7 shrink-0 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground"
    >
      {t("settings.colour.sample")}
    </span>
  );
}

const ColourField = kitField(function ColourField({
  name,
  label,
  help,
  options,
}: KitFieldProps & { options: readonly (CompanyColour | null)[] }) {
  const { field, frame, describedBy, required, error } = useKitField(name, help);
  const nameOf = useColourName();
  return (
    <FieldFrame label={label} help={help} frame={frame} group>
      <div className="flex flex-col gap-2">
        {options.map((option, index) => (
          <label
            key={keyOf(option)}
            className={cn(
              "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border border-input px-3 py-2 text-sm",
              "has-checked:border-foreground has-checked:bg-muted has-checked:font-medium",
              "has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
            )}
          >
            <span className="flex items-center gap-3">
              <input
                type="radio"
                id={index === 0 ? frame.id : undefined}
                ref={index === 0 ? field.ref : undefined}
                name={field.name}
                value={keyOf(option)}
                checked={field.value === keyOf(option)}
                onChange={() => field.onChange(keyOf(option))}
                onBlur={field.onBlur}
                aria-required={required || undefined}
                aria-invalid={error !== undefined}
                aria-describedby={describedBy}
                className="size-4 accent-foreground"
              />
              {nameOf(option)}
            </span>
            <ColourSample colour={option} />
          </label>
        ))}
      </div>
    </FieldFrame>
  );
}, "choice");

const colourFormValues = z.object({ colour: z.string().min(1) });

/** The logo's three colours, and ROUTIQ's (#889). The choice is only ever one of those shown. */
export function CompanyColourForm({
  settings,
  offered,
  client = commandClient,
  onDismiss,
}: CompanyFormProps & { offered: readonly CompanyColour[] }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const refresh = useRefreshCompanySettings();
  const conflict = useCompanyConflict(onDismiss);
  const [intent] = useState(() => createCommandIntent<SetCompanyColourPayload>(client, "set-company-colour", 1));
  const options = [...offered, null];
  const inForce = options.some((option) => keyOf(option) === keyOf(settings.colour)) ? keyOf(settings.colour) : undefined;
  const form = useCommandForm(colourFormValues, "set-company-colour", 1, {
    defaults: () => (inForce === undefined ? {} : { colour: inForce }),
    send: ({ colour }) =>
      intent.submit(
        { colour: options.find((option) => keyOf(option) === colour) ?? null },
        { expectedVersion: settings.version },
      ),
    success: { namespace: "settings", message: "colourSaved" },
    onDone: () => void refresh(),
    onDismiss,
    client,
  });
  const chosen = useWatch({ control: form.form.control, name: "colour" });

  return (
    <FormLayout
      kind="quick-entry"
      form={form}
      title={label("set-company-colour")}
      description={t("settings.colour.where")}
      ready={inForce === undefined || chosen !== inForce}
      {...conflict}
    >
      <ColourField name="colour" label={t("settings.colour.choice")} options={options} />
    </FormLayout>
  );
}
