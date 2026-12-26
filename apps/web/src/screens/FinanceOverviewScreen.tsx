import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMeContext } from "@/auth/me.js";
import { canReadMoneyOverview } from "@/finance/permissions.js";
import { MoneyOverviewBlocks } from "./FinanceDashboard.js";

/** Money › Overview. Who cannot read it opens on Entries. */
export function FinanceOverviewScreen() {
  const navigate = useNavigate();
  const me = useMeContext();
  // role-config: the overview read's own roles; a driver opens on Entries.
  const allowed = canReadMoneyOverview(me?.role, me?.enabledModules);
  useEffect(() => {
    if (me !== undefined && !allowed) void navigate({ to: "/finance/entries", replace: true });
  }, [me, allowed, navigate]);
  return allowed ? <MoneyOverviewBlocks /> : null;
}
