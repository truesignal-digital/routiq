import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { KitFieldProps } from "@/components/form/field.js";
import { QuantityField } from "@/components/form/fields.js";
import { kitField } from "@/components/form/form-layout.js";
import { formatLitres } from "@/lib/format.js";

export interface LitresFieldProps extends KitFieldProps {
  /** What the vehicle's tank holds, when somebody recorded it. */
  tankLitres?: number | undefined;
}

/** Whether typed litres are more than the tank holds. False while either is unknown. */
export function aboveTank(litres: unknown, tankLitres: number | undefined): boolean {
  return typeof litres === "number" && tankLitres !== undefined && litres > tankLitres;
}

/**
 * The litres of a fill-up. More than the tank holds is warned about and still
 * saved (#766): the tank size may be the wrong one, and the entry then waits
 * for somebody to check it.
 */
export const LitresField = kitField(function LitresField({ tankLitres, help, ...props }: LitresFieldProps) {
  const { t, i18n } = useTranslation();
  const typed: unknown = useWatch({ name: props.name });
  return (
    <QuantityField
      {...props}
      tenths
      unit={t("form.units.litres")}
      help={
        tankLitres !== undefined && aboveTank(typed, tankLitres) ? (
          <span role="status" className="text-warning-foreground">
            {t("finance.record.aboveTank", { tank: formatLitres(tankLitres, i18n.language) })}
          </span>
        ) : (
          help
        )
      }
    />
  );
}, "quantity");
