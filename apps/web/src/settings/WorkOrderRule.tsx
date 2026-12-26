import { useTranslation } from "react-i18next";
import { formatMoney } from "../lib/format.js";

/** The one rule every work order meets, whoever writes it, apart from the Director's own. */
export function WorkOrderRule({ limitMinor, currency }: { limitMinor: number; currency: string }) {
  const { t } = useTranslation();
  const amount = formatMoney(limitMinor, { currency });
  return (
    <ul
      aria-label={t("settings.approvals.ruleWorkOrders")}
      className="flex flex-col gap-0.5 text-sm tabular-nums"
    >
      <li>{t("settings.approvals.workOrder.upTo", { amount })}</li>
      <li>{t("settings.approvals.workOrder.above", { amount })}</li>
    </ul>
  );
}
