import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { FileText, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { LoadingState } from "@/components/page";
import { PermissionDenied } from "@/components/permission-denied.js";
import { buttonVariants } from "@/components/ui/button";
import { activeMoneyTab, MONEY_TAB_PATH, visibleMoneyTabs, type MoneyTab } from "@/finance/moneyTabs.js";
import { canReadFinanceEntries, canRecordFinance, entriesScope } from "@/finance/permissions.js";
import { useFinanceSummary } from "@/finance/useFinanceSummary.js";
import { useBranchScopedParams, type BranchScopedParams } from "@/shell/branch-scope.js";
import { useNavCounts } from "@/shell/useNavCounts.js";

/**
 * The Money page (#664): one header and one tab bar over its sections. The tabs are child routes, so the header stays put while only
 * the area under the tabs changes, and each tab has its own address.
 */
export function FinanceScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me === undefined) return <LoadingState label={t("finance.entries.loading")} />;
  if (!canReadFinanceEntries(me.role, me.enabledModules)) {
    return (
      <PermissionDenied
        title={t("finance.entries.title")}
        icon={<FileText className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  return <MoneyPage />;
}

function MoneyPage() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const active = activeMoneyTab(pathname);
  const tabs = visibleMoneyTabs(me?.role, me?.enabledModules);
  const canApprove = tabs.includes("approve");
  // The approver's queue count, from the read that also feeds the tiles: the
  // same entries the To approve tab lists for the shell's branch.
  const summary = useFinanceSummary(canApprove).data;
  // Until it answers, the sidebar's count holds the badge's place, so the tabs after it stay still.
  const { branchId } = useBranchScopedParams<BranchScopedParams>({});
  const navCounts = useNavCounts();
  const known = summary === undefined && branchId === undefined ? navCounts.moneyWaiting : summary?.waiting?.count;
  const waiting = canApprove ? known : undefined;
  // role-config: a driver's Money holds only what they recorded (#264, #619).
  const ownOnly = entriesScope(me?.role) === "OWN_ENTRIES";

  const tabList: ModulePageTab<MoneyTab>[] = tabs.map((tab) => ({
    key: tab,
    label: t(`finance.page.tabs.${tab}`),
    to: MONEY_TAB_PATH[tab],
    ...(tab === "approve" && waiting !== undefined
      ? { count: waiting, countLabel: t("finance.page.tabs.waitingCount", { count: waiting }) }
      : {}),
  }));

  return (
    <ModulePage
      title={t("finance.entries.title")}
      tabsLabel={t("finance.page.tabs.label")}
      tabs={tabList}
      active={active}
      action={
        // An accounting month's own main button is closing it (#890).
        active !== "months" && canRecordFinance(me?.role, me?.enabledModules) ? (
          // A link styled as a button: Base UI's Button would announce it as
          // a button (#136). The page's one primary action, on every other tab.
          <Link to="/finance/record" className={buttonVariants()}>
            <Plus aria-hidden />
            {label("record-expense")}
          </Link>
        ) : undefined
      }
    >
      <Outlet />
    </ModulePage>
  );
}
