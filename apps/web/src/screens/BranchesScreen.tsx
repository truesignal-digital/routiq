import { useState } from "react";
import { Building2, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { BranchesList } from "@/branches/BranchesList.js";
import { CreateBranchDialog } from "@/branches/CreateBranchDialog.js";
import { canAdministerBranches } from "@/branches/permissions.js";
import { useCommandLabel } from "@/commands/labels.js";
import { PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { Button } from "@/components/ui/button";

/**
 * The page around the company's branches. Direction only, matching
 * `/v1/branches` and the commands behind it.
 */
export function BranchesScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const [adding, setAdding] = useState(false);

  // A non-admin is never routed here by the shell; reaching the URL directly
  // still gets the reason rather than an empty table or a raw 403.
  if (me !== undefined && !canAdministerBranches(me.role)) {
    return (
      <PermissionDenied
        title={t("branches.title")}
        icon={<Building2 className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title={t("branches.title")}
        actions={
          <Button type="button" onClick={() => setAdding(true)}>
            <Plus className="size-4" aria-hidden />
            {label("create-branch")}
          </Button>
        }
      />
      <div className="mt-6">
        <BranchesList />
      </div>
      <CreateBranchDialog open={adding} onOpenChange={setAdding} />
    </PageContainer>
  );
}
