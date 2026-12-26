import { useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { FileUp, Plus, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { AddBranchButton } from "@/branches/AddBranchButton.js";
import { canAdministerBranches } from "@/branches/permissions.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ModulePage, type ModulePageTab } from "@/components/module-page";
import { PermissionDenied } from "@/components/permission-denied.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { ApprovalSettings } from "@/settings/ApprovalSettings.js";
import { canChangeCategories } from "@/settings/categories.js";
import { CategoriesSection } from "@/settings/CategoriesSection.js";
import { CompanySection } from "@/settings/CompanySection.js";
import { canManageCompanySettings, hasApprovals } from "@/settings/permissions.js";
import { BranchesScreen } from "./BranchesScreen.js";

type SettingsTab = "company" | "branches" | "categories" | "approvals";

/**
 * Company → Company settings (#889): the company's own details and logo, its
 * branches, its categories, and what needs an approval. Core, so it stays
 * whatever modules are on; only the approvals need something to approve.
 */
export function CompanySettingsScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const { tab } = useSearch({ strict: false }) as { tab?: SettingsTab };
  const [creatingCategory, setCreatingCategory] = useState(false);

  if (me === undefined) return null;
  if (!canManageCompanySettings(me.role)) {
    return (
      <PermissionDenied
        title={t("settings.title")}
        icon={<Settings className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  // An old link to Branches still says why, for an Administrator.
  if (tab === "branches" && !canAdministerBranches(me.role)) return <BranchesScreen />;

  const page = (key: SettingsTab, name: string): ModulePageTab<SettingsTab> => ({
    key,
    label: name,
    to: "/more/company",
    search: { tab: key === "company" ? undefined : key },
  });
  const tabs = [
    page("company", t("settings.tabs.company")),
    ...(canAdministerBranches(me.role) ? [page("branches", t("branches.title"))] : []),
    page("categories", t("settings.tabs.categories")),
    ...(hasApprovals(me.enabledModules) ? [page("approvals", t("settings.approvals.title"))] : []),
  ];
  const active = tabs.find((candidate) => candidate.key === tab)?.key ?? "company";

  const action =
    active === "company" ? (
      <Link to="/more/import" className={buttonVariants({ variant: "outline" })}>
        <FileUp className="size-4" aria-hidden />
        {t("imports.title")}
      </Link>
    ) : active === "branches" ? (
      <AddBranchButton />
    ) : active === "categories" && canChangeCategories(me.role) ? (
      <Button type="button" onClick={() => setCreatingCategory(true)}>
        <Plus className="size-4" aria-hidden />
        {label("create-category")}
      </Button>
    ) : undefined;

  return (
    <ModulePage title={t("settings.title")} action={action} tabs={tabs} active={active} tabsLabel={t("settings.tabs.label")}>
      {active === "company" && <CompanySection />}
      {active === "branches" && <BranchesScreen />}
      {active === "categories" && (
        <CategoriesSection creating={creatingCategory} onCreated={() => setCreatingCategory(false)} />
      )}
      {active === "approvals" && <ApprovalSettings />}
    </ModulePage>
  );
}
