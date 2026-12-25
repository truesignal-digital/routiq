import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { formatMoney, profitOrLoss } from "@/lib/format.js";
import { notPosted } from "./money-view.js";

/** The dashboard's amounts as text, a period with nothing posted said in words. */
export function useAmounts(overview: FinanceOverviewResponse) {
  const { t } = useTranslation();
  const currency = overview.currency;
  const orNothing = (text: (minor: number) => string) => (minor: number) =>
    notPosted(overview, minor) ? t("finance.overview.change.nothingPosted") : text(minor);
  return {
    money: orNothing((minor) => formatMoney(minor, { currency })),
    signed: orNothing((minor) => formatMoney(minor, { currency, sign: { context: "net" } })),
    /** "Profit 1 000 FCFA", "Loss 1 000 FCFA". */
    result: orNothing((minor) => profitOrLoss(minor, { currency }).text),
    /** Under a "Profit" heading, where only a loss needs its word. */
    underProfit: orNothing((minor) => {
      const { kind, text, amount } = profitOrLoss(minor, { currency });
      return kind === "loss" ? text : amount;
    }),
  };
}
