import type { ApprovalChainStep } from "@routiq/contracts";
import type { TFunction } from "i18next";
import { formatMoney } from "../lib/format.js";

/** "Up to FCFA 150,000: posts directly", one band of the member's chain. */
export function stepText(
  t: TFunction,
  steps: readonly ApprovalChainStep[],
  index: number,
  currency: string,
): string {
  const step = steps[index];
  if (step === undefined) return "";
  const below = index > 0 ? steps[index - 1]?.upToMinor : null;
  const bound = step.upToMinor !== null ? "upTo" : below != null ? "above" : "any";
  const amount = formatMoney(step.upToMinor ?? below ?? null, { currency });
  return t("approvalRules.step", { bound, amount, outcome: step.outcome });
}
