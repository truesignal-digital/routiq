import { Link } from "@tanstack/react-router";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { canApproveEntries } from "@/finance/permissions.js";
import { formatMoney } from "@/lib/format.js";

/** What the figures leave out until someone approves it; the way to approve it for those who can. */
export function NotCountedYet({ overview }: { overview: FinanceOverviewResponse }) {
  const { t } = useTranslation();
  const me = useMeContext();
  const { count, amountMinor } = overview.notCounted.waitingApproval;
  const sentence = t("finance.overview.counted.waiting", {
    count,
    amount: formatMoney(amountMinor, { currency: overview.currency }),
  });
  if (!canApproveEntries(me?.role, me?.enabledModules)) return sentence;
  return (
    <Link to="/finance/approve" className="underline underline-offset-4 hover:text-foreground">
      {sentence}
    </Link>
  );
}
